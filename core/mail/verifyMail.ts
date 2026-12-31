import { registerSecretValues } from '../secrets';

/**
 * READING THE VERIFICATION MAIL (Microsoft Graph, "application permission" - the script signs in as an app, never as a person, so there is
 * no password and no two-factor prompt). It only ever asks for the newest messages of ONE mailbox, takes the "Verify Email" link out of the
 * newest matching one, and keeps nothing else. The mail body and the link are never written to a report.
 *
 * Needed in .env:  GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET (encrypted on the next start)
 * Optional:        GRAPH_MAILBOX = the mailbox to read (default: the address that was used for the sign-up)
 */
export interface GraphConfig { tenantId: string; clientId: string; clientSecret: string; mailbox?: string }

export interface MailMessage { id: string; subject: string; from: string; to: string[]; received: string; html: string }

export interface MailRule {
  from: string;
  subject: string;
  /** The sign-up address: only a mail sent to it counts (skipped when empty). */
  to?: string;
  /** Only mail received at or after this time counts (the moment the sign-up form was sent, minus a little clock difference). */
  since: Date;
}

/** The Graph settings from the environment, or undefined when they are not all there (the script then asks a person to click the link). */
export function graphConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GraphConfig | undefined {
  const t = (env.GRAPH_TENANT_ID || '').trim();
  const c = (env.GRAPH_CLIENT_ID || '').trim();
  const s = (env.GRAPH_CLIENT_SECRET || '').trim();
  if (!t || !c || !s) return undefined;
  registerSecretValues([s]);
  return { tenantId: t, clientId: c, clientSecret: s, mailbox: (env.GRAPH_MAILBOX || '').trim() || undefined };
}

const addr = (s: string): string => s.trim().toLowerCase();

/** Does this message count as "the verification mail for this sign-up"? */
export function matchesMail(m: MailMessage, rule: MailRule): boolean {
  if (addr(m.from) !== addr(rule.from)) return false;
  if (!m.subject.toLowerCase().includes(rule.subject.toLowerCase())) return false;
  if (rule.to && !m.to.map(addr).includes(addr(rule.to))) return false;
  const t = Date.parse(m.received);
  return Number.isFinite(t) && t >= rule.since.getTime();
}

/** The verification code (6-8 digits) in a mail such as GitHub's "Please verify your device". Only the first code in the text is returned. */
export function extractCode(html: string, pattern: RegExp = /\b(\d{6,8})\b/): string | undefined {
  const text = html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ');
  // with the default pattern the number right after the word "code" wins ("Verification code: 123456"), otherwise the first 6-8 digit number
  const m = (pattern.source === /\b(\d{6,8})\b/.source ? /code\D{0,40}\b(\d{6,8})\b/i.exec(text) : null) ?? pattern.exec(text);
  return m ? m[1] ?? m[0] : undefined;
}

const decodeEntities = (s: string): string =>
  s.replace(/&amp;/gi, '&').replace(/&#38;/g, '&').replace(/&quot;/gi, '"').replace(/&#39;/g, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
const stripTags = (s: string): string => decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * The address behind the "Verify Email" button. The link must be http(s) and its host must be one of `allowedHosts` - a mail is outside
 * data, so a link that points anywhere else is refused instead of opened.
 */
export function extractVerifyLink(html: string, linkText: string, allowedHosts: string[]): string {
  const anchors: Array<{ href: string; text: string }> = [];
  const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) anchors.push({ href: decodeEntities(m[1] ?? m[2] ?? '').trim(), text: stripTags(m[3]) });
  const wanted = anchors.find((a) => a.text.toLowerCase().includes(linkText.toLowerCase())) ?? anchors.find((a) => /verify-?email/i.test(a.href));
  if (!wanted) throw new Error(`The mail has no "${linkText}" link.`);
  let u: URL;
  try { u = new URL(wanted.href); } catch { throw new Error(`The "${linkText}" link is not a valid web address.`); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`The "${linkText}" link is not a web address.`);
  const ok = allowedHosts.map((h) => h.toLowerCase()).includes(u.hostname.toLowerCase());
  if (!ok) throw new Error(`The "${linkText}" link points to ${u.hostname}, which is not one of the allowed hosts (${allowedHosts.join(', ')}) - it was NOT opened.`);
  return u.toString();
}

/** What may be shown in a log or report about a link: the host and the path, never the token. */
export const describeLink = (link: string): string => {
  const u = new URL(link);
  return `${u.origin}${u.pathname}`;
};

type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** fetch that turns a dropped connection ("fetch failed") into a readable message and tries 3 times before giving up. */
async function netFetch(url: string, init?: Parameters<FetchFn>[1]): ReturnType<FetchFn> {
  let last = '';
  for (let i = 1; i <= 3; i += 1) {
    try { return (await fetch(url, init as RequestInit)) as unknown as Awaited<ReturnType<FetchFn>>; } catch (e) {
      const err = e as Error & { cause?: { code?: string; message?: string } };
      last = err.cause?.code || err.cause?.message || err.message;
      await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
  throw new Error(`Network problem while talking to ${new URL(url).host}: ${last} (internet, VPN or proxy dropped the connection).`);
}

export class GraphMailbox {
  private token?: { value: string; until: number };
  constructor(private readonly cfg: GraphConfig, private readonly doFetch: FetchFn = (url, init) => netFetch(url, init)) {}

  private async accessToken(): Promise<string> {
    if (this.token && this.token.until > Date.now() + 60_000) return this.token.value;
    const body = new URLSearchParams({
      client_id: this.cfg.clientId,
      client_secret: this.cfg.clientSecret,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    }).toString();
    const r = await this.doFetch(`https://login.microsoftonline.com/${encodeURIComponent(this.cfg.tenantId)}/oauth2/v2.0/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    });
    const text = await r.text();
    let j: { access_token?: string; expires_in?: number; error?: string; error_description?: string } = {};
    try { j = JSON.parse(text); } catch { /* not JSON */ }
    if (!r.ok || !j.access_token) {
      const why = (j.error_description || j.error || `HTTP ${r.status}`).split('\n')[0];
      throw new Error(`Microsoft sign-in of the mail app failed: ${why} (check GRAPH_TENANT_ID, GRAPH_CLIENT_ID and that the secret has not expired).`);
    }
    this.token = { value: j.access_token, until: Date.now() + (j.expires_in ?? 3000) * 1000 };
    return j.access_token;
  }

  /** The newest messages of the inbox (most recent first). */
  async newest(mailbox: string, top = 25): Promise<MailMessage[]> {
    const token = await this.accessToken();
    const select = 'id,subject,from,toRecipients,receivedDateTime,body';
    const url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/messages?$top=${top}&$orderby=${encodeURIComponent('receivedDateTime desc')}&$select=${select}`;
    const r = await this.doFetch(url, { headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.body-content-type="html"' } });
    const text = await r.text();
    if (r.status === 403 || r.status === 401) {
      throw new Error(`The mail app was refused for the mailbox "${mailbox}" (HTTP ${r.status}): it needs the Microsoft Graph application permission Mail.Read with admin consent, and no policy may block this mailbox.`);
    }
    if (r.status === 404) throw new Error(`The mailbox "${mailbox}" was not found (HTTP 404). Check GRAPH_MAILBOX / the sign-up address.`);
    if (!r.ok) throw new Error(`Reading the mailbox failed (HTTP ${r.status}).`);
    const j = JSON.parse(text) as { value?: Array<{ id: string; subject?: string; from?: { emailAddress?: { address?: string } }; toRecipients?: Array<{ emailAddress?: { address?: string } }>; receivedDateTime?: string; body?: { content?: string } }> };
    return (j.value ?? []).map((m) => ({
      id: m.id,
      subject: m.subject ?? '',
      from: m.from?.emailAddress?.address ?? '',
      to: (m.toRecipients ?? []).map((x) => x.emailAddress?.address ?? '').filter(Boolean),
      received: m.receivedDateTime ?? '',
      html: m.body?.content ?? '',
    }));
  }

  /** Waits (polling) for the newest message that matches the rule. Returns undefined when `waitMs` passes without one. */
  async waitForMatch(mailbox: string, rule: MailRule, waitMs: number, everyMs = 5000, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<MailMessage | undefined> {
    const deadline = Date.now() + waitMs;
    let netError: Error | undefined;
    for (;;) {
      let found: MailMessage | undefined;
      try {
        found = (await this.newest(mailbox)).filter((m) => matchesMail(m, rule)).sort((a, b) => Date.parse(b.received) - Date.parse(a.received))[0];
        netError = undefined;
      } catch (e) {
        if (!/^Network problem/.test((e as Error).message)) throw e; // a refused / wrong-secret answer is final; a dropped connection is retried
        netError = e as Error;
      }
      if (found) return found;
      if (Date.now() + everyMs > deadline) { if (netError) throw netError; return undefined; }
      await sleep(everyMs);
    }
  }
}
