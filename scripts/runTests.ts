import { spawnSync } from 'child_process';
import * as path from 'path';
import { RUN_DIR, ROOT } from '../core/paths'; // fixes the RUN_ID, which the test process inherits, so both use the same results folder
import { loadInput } from '../core/excel/readInput';
import { loadDotEnv } from '../core/env';
import { buildAllureReport } from '../core/reporting/allureBuild';

/** npm test: runs the tests (same as `playwright test modules/flow`), then builds the Allure report of that run. */
try { loadInput(); } catch { /* reported by the test run itself */ }
try { loadDotEnv(); } catch { /* reported by the test run itself */ }
const extra = process.argv.slice(2);
/**
 * START_AT in .env decides where the end-to-end run starts:
 *   login  (default)  the account already exists: sign in, then the normal journey (Change repository -> repository -> branch -> ...).
 *   signup            a NEW customer: sign up -> verify the e-mail -> sign in -> Billing -> Stripe -> connect GitHub, THEN the same normal journey.
 */
const startAt = (process.env.START_AT || 'login').trim().toLowerCase();
if (startAt !== 'login' && startAt !== 'signup') { console.log(`START_AT must be "login" or "signup" (it is "${startAt}").`); process.exit(1); }
if (startAt === 'signup') {
  console.log('START_AT=signup: the first-time flow runs first, then the normal journey with the new account.\n');
  const ft = spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'ts-node', 'dist', 'bin.js'), path.join(ROOT, 'scripts', 'runFirstTime.ts'), ...extra], { stdio: 'inherit', cwd: ROOT, env: process.env });
  process.exit(ft.status ?? 1); // runFirstTime builds the one Allure report itself
}
console.log('START_AT=login: signing in with the existing account (the normal journey).\n');
const cli = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js');
const r = spawnSync(process.execPath, [cli, 'test', 'modules/flow', ...extra], { stdio: 'inherit', cwd: ROOT, env: process.env });
buildAllureReport(RUN_DIR, { open: false });
process.exit(r.status ?? 1);
