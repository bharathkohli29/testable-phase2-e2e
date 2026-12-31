import { loadInput } from '../core/excel/readInput';
import { credentialFromEnv } from '../core/env';
import { graphConfigFromEnv, GraphMailbox, matchesMail } from '../core/mail/verifyMail';
import { loadOnboarding, readState } from '../core/onboarding/config';

/**
 * npm run mail:check - tries the mail reading ALONE, before a full run. It signs in as the Graph app, lists the 5 newest messages of the WHOLE mailbox (Inbox, Junk, other folders)
 * (date, sender, subject - never the text), and says whether one of them is a Testable verification mail. It reads only; nothing is sent or changed.
 */
async function main(): Promise<void> {
  try { loadInput(); } catch (e) { if (!/^\.env/.test((e as Error).message)) console.log(`(Input sheet: ${(e as Error).message.split('\n')[0]})`); }
  const cfg = loadOnboarding();
  const graph = graphConfigFromEnv();
  if (!graph) {
    console.log('GRAPH_TENANT_ID, GRAPH_CLIENT_ID and GRAPH_CLIENT_SECRET are not all in .env, so the script cannot read the mailbox yet.');
    process.exit(1);
  }
  const mailbox = graph.mailbox || credentialFromEnv('ONBOARD_EMAIL') || readState().last?.email || cfg.emails[0];
  console.log(`Reading the inbox of ${mailbox} as the app (tenant ${graph.tenantId}, client ${graph.clientId}) ...`);
  const list = await new GraphMailbox(graph).newest(mailbox, 5);
  console.log(`Signed in and read the mailbox: OK (${list.length} message(s) found)\n`);
  for (const m of list) console.log(`  ${m.received}  from ${m.from}  -  ${m.subject}`);
  const rule = { from: cfg.mail.from, subject: cfg.mail.subject, since: new Date(0) };
  const hit = list.filter((m) => matchesMail(m, rule));
  console.log(hit.length ? `\n${hit.length} of them look like a Testable verification mail (sender ${cfg.mail.from}, subject "${cfg.mail.subject}").` : `\nNone of the 5 newest is a Testable verification mail (that is fine for this check: reading the mailbox works).`);
}

main().catch((e) => { console.error(`\n✘ ${(e as Error).message}`); process.exit(1); });
