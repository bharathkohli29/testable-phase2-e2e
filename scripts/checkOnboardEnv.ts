import { credentialFromEnv, loadDotEnv } from '../core/env';
import { readState } from '../core/onboarding/config';

/** npm run check:env - shows what the first-time flow will use (the e-mail is masked, no password is printed) and whether the sign-up address is still free. */
try { loadDotEnv(); } catch (e) { console.log((e as Error).message); }
const mask = (e: string): string => (e ? e.replace(/^(.{1,2}).*@/, '$1***@') : '(empty)');
const email = (credentialFromEnv('ONBOARD_EMAIL') || '').trim();
const state = readState();
const used = state.used.some((u) => u.toLowerCase() === email.toLowerCase());
console.log(`START_AT          : ${process.env.START_AT || 'login'}`);
console.log(`ONBOARD_EMAIL     : ${mask(email)}${email ? (used ? '   <-- ALREADY USED for a sign-up: put a NEW address' : '   (free)') : ''}`);
console.log(`ONBOARD_PASSWORD  : ${credentialFromEnv('ONBOARD_PASSWORD') ? 'set' : 'EMPTY'}`);
console.log(`ONBOARD_ORG_NAME  : ${process.env.ONBOARD_ORG_NAME || '(from config/onboarding.json)'}`);
console.log(`ONBOARD_FULL_NAME : ${process.env.ONBOARD_FULL_NAME || '(from config/onboarding.json)'}`);
console.log(`GITHUB_EMAIL      : ${mask((credentialFromEnv('GITHUB_EMAIL') || '').trim())}  (its mailbox is read for the GitHub code)`);
console.log(`GITHUB_PASSWORD   : ${credentialFromEnv('GITHUB_PASSWORD') ? 'set' : 'EMPTY'}`);
console.log(`GRAPH settings    : ${process.env.GRAPH_TENANT_ID && process.env.GRAPH_CLIENT_ID && process.env.GRAPH_CLIENT_SECRET ? 'set' : 'MISSING'}`);
if (process.env.START_AT === 'signup' && (!email || used)) { console.log('\nNOT READY: START_AT=signup needs a new, unused ONBOARD_EMAIL.'); process.exit(1); }
console.log('\nREADY for a new sign-up.');
