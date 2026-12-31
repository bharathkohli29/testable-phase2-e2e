import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ROOT } from '../core/paths';
import { loadObjects } from '../core/keywords/objects';
import { loadExpected } from '../core/keywords/expected';
import { describeLink, extractCode, extractVerifyLink, GraphMailbox, graphConfigFromEnv, matchesMail, MailMessage } from '../core/mail/verifyMail';
import { fillStamp, loadOnboarding, markUsed, pickEmail, readState } from '../core/onboarding/config';

/** npm run selftest:onboarding - checks the first-time flow's own logic WITHOUT a browser, a mailbox or the site. */
let n = 0;
const ok = (name: string): void => { n += 1; console.log(`  ✔ ${name}`); };
const throwsWith = (fn: () => unknown, part: string, name: string): void => {
  let msg = '';
  try { fn(); } catch (e) { msg = (e as Error).message; }
  assert.ok(msg.includes(part), `${name}: expected an error containing "${part}", got "${msg}"`);
  ok(name);
};

async function main(): Promise<void> {
  // ── settings file
  const cfg = loadOnboarding();
  ok('config/onboarding.json is valid');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onb-'));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bad = (patch: (c: any) => void, part: string, name: string): void => {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'onboarding.json'), 'utf8'));
    patch(c);
    const f = path.join(tmp, `bad-${n}.json`);
    fs.writeFileSync(f, JSON.stringify(c));
    throwsWith(() => loadOnboarding(f), part, name);
  };
  bad((c) => (c.stripe.card = '4111111111111112'), 'TEST card', 'a card number that is not on Stripe\'s test list is refused');
  bad((c) => (c.emails = ['name+1@testable.cloud']), 'without a + ', 'a plus-address in "emails" is refused');
  bad((c) => c.steps.push({ key: 'signup', enabled: true }), 'listed twice', 'a step listed twice is refused');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  bad((c) => (c.steps = c.steps.map((s: any) => ({ ...s, enabled: false }))), 'at least one step', 'all steps switched off is refused');
  bad((c) => (c.account.type = 'company'), 'organisation or individual', 'an unknown account type is refused');
  bad((c) => (c.mail.waitSec = 0), 'mail.waitSec', 'a zero wait is refused');
  assert.match(fillStamp('Org {{stamp}}', new Date(2026, 10, 24, 13, 5)), /^Org 20261124-1305$/);
  ok('{{stamp}} becomes the date and time');

  // ── remembering used addresses
  const sf = path.join(tmp, 'state.json');
  const c2 = { ...cfg, emails: ['a@x.com', 'b@x.com'] };
  assert.equal(pickEmail(c2, undefined, readState(sf)), 'a@x.com');
  markUsed('a@x.com', sf);
  assert.equal(pickEmail(c2, undefined, readState(sf)), 'b@x.com');
  markUsed('B@x.com', sf);
  throwsWith(() => pickEmail(c2, undefined, readState(sf)), 'already been used', 'a used address is not picked again (any letter case)');
  assert.equal(pickEmail(c2, 'me@x.com', readState(sf)), 'me@x.com');
  assert.equal(readState(sf).last?.email, 'B@x.com');
  ok('the address list is used in order, ONBOARD_EMAIL wins, the last account is remembered');

  // ── which mail counts
  const since = new Date('2026-11-24T10:00:00Z');
  const mail = (o: Partial<MailMessage> = {}): MailMessage => ({
    id: '1', subject: 'Verify your Testable account', from: 'no-reply@testable.cloud', to: ['qa01@testable.cloud'], received: '2026-11-24T10:01:00Z', html: '', ...o,
  });
  const rule = { from: 'no-reply@testable.cloud', subject: 'Verify your Testable account', to: 'QA01@testable.cloud', since };
  assert.ok(matchesMail(mail(), rule));
  assert.ok(!matchesMail(mail({ from: 'someone@else.com' }), rule));
  assert.ok(!matchesMail(mail({ subject: 'Weekly digest' }), rule));
  assert.ok(!matchesMail(mail({ to: ['other@testable.cloud'] }), rule));
  assert.ok(!matchesMail(mail({ received: '2026-11-24T09:00:00Z' }), rule));
  assert.ok(matchesMail(mail({ to: ['other@testable.cloud'] }), { ...rule, to: undefined }));
  ok('a mail counts only for the right sender, subject, recipient and time');

  // ── the link in the mail
  const hosts = ['qa-app.testable.cloud'];
  const html = '<p>Hi</p><a href="https://example.com/x">Unsubscribe</a><a style="x" href="https://qa-app.testable.cloud/verify-email?token=abc&amp;u=1"><span>Verify Email</span></a>';
  assert.equal(extractVerifyLink(html, 'Verify Email', hosts), 'https://qa-app.testable.cloud/verify-email?token=abc&u=1');
  assert.equal(describeLink('https://qa-app.testable.cloud/verify-email?token=abc&u=1'), 'https://qa-app.testable.cloud/verify-email');
  ok('the "Verify Email" link is found, &amp; is decoded, the log text has no token');
  throwsWith(() => extractVerifyLink('<a href="https://evil.example/verify-email?t=1">Verify Email</a>', 'Verify Email', hosts), 'NOT opened', 'a link to another host is refused');
  throwsWith(() => extractVerifyLink('<a href="javascript:alert(1)">Verify Email</a>', 'Verify Email', hosts), 'not a web address', 'a javascript: link is refused');
  throwsWith(() => extractVerifyLink('<p>nothing</p>', 'Verify Email', hosts), 'no "Verify Email" link', 'a mail without the link is reported');

  assert.equal(extractCode('<style>.a{width:100000px}</style><p>Hey! Verification code: <b>482 913</b> no</p><p>Verification code: <b>482913</b></p>'), '482913');
  assert.equal(extractCode('<p>No code here, order 12345</p>'), undefined);
  ok('the 6-digit code is taken out of a GitHub-style mail (styles and short numbers are ignored)');

  // ── Microsoft Graph (a made-up server)
  assert.equal(graphConfigFromEnv({}), undefined);
  assert.equal(graphConfigFromEnv({ GRAPH_TENANT_ID: 't', GRAPH_CLIENT_ID: 'c' } as NodeJS.ProcessEnv), undefined);
  const g = graphConfigFromEnv({ GRAPH_TENANT_ID: 't', GRAPH_CLIENT_ID: 'c', GRAPH_CLIENT_SECRET: 'SeCrEt-value', GRAPH_MAILBOX: 'm@x.com' } as NodeJS.ProcessEnv)!;
  assert.equal(g.mailbox, 'm@x.com');
  ok('Graph is used only when tenant, client and secret are all there');
  const calls: Array<{ url: string; body?: string; auth?: string }> = [];
  const messages = {
    value: [
      { id: 'old', subject: 'Verify your Testable account', from: { emailAddress: { address: 'no-reply@testable.cloud' } }, toRecipients: [{ emailAddress: { address: 'qa01@testable.cloud' } }], receivedDateTime: '2026-11-24T10:01:00Z', body: { content: '<a href="https://qa-app.testable.cloud/verify-email?token=OLD">Verify Email</a>' } },
      { id: 'new', subject: 'Verify your Testable account', from: { emailAddress: { address: 'no-reply@testable.cloud' } }, toRecipients: [{ emailAddress: { address: 'qa01@testable.cloud' } }], receivedDateTime: '2026-11-24T10:03:00Z', body: { content: '<a href="https://qa-app.testable.cloud/verify-email?token=NEW">Verify Email</a>' } },
    ],
  };
  const fake = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    calls.push({ url, body: init?.body, auth: init?.headers?.Authorization });
    if (url.includes('/oauth2/v2.0/token')) return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'TOKEN', expires_in: 3600 }) };
    return { ok: true, status: 200, text: async () => JSON.stringify(messages) };
  };
  const box = new GraphMailbox(g, fake);
  const found = await box.waitForMatch('qa01@testable.cloud', { ...rule, to: 'qa01@testable.cloud' }, 1000, 10, async () => undefined);
  assert.equal(found?.id, 'new');
  assert.match(extractVerifyLink(found!.html, 'Verify Email', hosts), /token=NEW$/);
  ok('with two verification mails the NEWEST one is used (a resend makes the old link invalid)');
  assert.ok(calls[0].url.includes('/t/oauth2/v2.0/token') && /grant_type=client_credentials/.test(calls[0].body ?? '') && /graph\.microsoft\.com%2F\.default/.test(calls[0].body ?? ''));
  assert.ok(calls[1].url.startsWith('https://graph.microsoft.com/v1.0/users/qa01%40testable.cloud/messages?') && calls[1].auth === 'Bearer TOKEN');
  ok('the token request and the mailbox request are built correctly');
  const denied = new GraphMailbox(g, async (url) => (url.includes('/token') ? { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'T', expires_in: 3600 }) } : { ok: false, status: 403, text: async () => '{}' }));
  await assert.rejects(() => denied.newest('x@y.com'), /Mail\.Read with admin consent/);
  ok('a refused mailbox gives a message that names the missing permission');
  const badSecret = new GraphMailbox(g, async () => ({ ok: false, status: 401, text: async () => JSON.stringify({ error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.\r\nTrace ID: 1' }) }));
  await assert.rejects(() => badSecret.newest('x@y.com'), (e: Error) => /Invalid client secret/.test(e.message) && !e.message.includes('SeCrEt-value'));
  ok('a wrong secret is explained and the secret itself never appears in the message');
  const none = new GraphMailbox(g, async (url) => (url.includes('/token') ? { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'T', expires_in: 3600 }) } : { ok: true, status: 200, text: async () => JSON.stringify({ value: [] }) }));
  let slept = 0;
  assert.equal(await none.waitForMatch('x@y.com', rule, 50, 20, async () => { slept += 1; }), undefined);
  assert.ok(slept >= 1);
  ok('no mail within the wait time gives "not found" (the step then reports it)');

  // ── the screen objects and texts the spec uses
  const repo = loadObjects();
  const exp = loadExpected();
  const spec = fs.readFileSync(path.join(ROOT, 'modules', 'onboarding', 'onboarding.spec.ts'), 'utf8');
  const keys = new Set([...spec.matchAll(/'((?:onboarding|stripe|github|shell)\.[A-Za-z0-9._-]+)'/g)].map((m) => m[1]));
  const missing = [...keys].filter((k) => !/\.(json|md)$/.test(k) && !(k in repo) && !(k in exp));
  assert.deepEqual(missing, [], `Names used by the spec but not defined: ${missing.join(', ')}`);
  ok(`all ${keys.size} object / text names used by the spec exist`);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${n} checks passed.`);
}

main().catch((e) => { console.error(`\n✘ ${(e as Error).message}`); process.exit(1); });
