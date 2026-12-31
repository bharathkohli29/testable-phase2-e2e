import { spawnSync } from 'child_process';
import * as path from 'path';
import { RUN_DIR, ROOT } from '../core/paths'; // fixes the RUN_ID, so both parts write into the same results folder
import { credentialFromEnv, loadDotEnv } from '../core/env';
import { loadOnboarding, readState } from '../core/onboarding/config';
import { buildAllureReport } from '../core/reporting/allureBuild';

/**
 * npm run test:first-time
 *   part 1: the first-time account flow (modules/onboarding): a NEW account is created, verified, subscribed and connected to GitHub;
 *   part 2: the normal journey (modules/flow) with THAT account - the saved .env is not changed, the new e-mail and password are given to part 2 only.
 * Part 2 starts only when part 1 passed. One Allure report is built for both parts.
 */
try { loadDotEnv(); } catch (e) { console.log(`\n${(e as Error).message}\n`); }
const extra = process.argv.slice(2);
const cli = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js');
const run = (spec: string, env: NodeJS.ProcessEnv): number | null =>
  spawnSync(process.execPath, [cli, 'test', spec, ...extra], { stdio: 'inherit', cwd: ROOT, env }).status;

let code = run('modules/onboarding', process.env);
if (code === 0) {
  const last = readState().last;
  const password = credentialFromEnv('ONBOARD_PASSWORD');
  if (!last?.email || !password) {
    console.log('\nThe first-time flow passed, but the new account is not in .state/onboarding.json or ONBOARD_PASSWORD is empty, so the normal journey was not started.');
    code = 1;
  } else {
    const envName = (process.env.TEST_ENV || 'QA').trim().toUpperCase() === 'DEV' ? 'DEV' : 'QA';
    const site = loadOnboarding().siteUrl;
    console.log(`\n══════════ PART 2: the normal journey, signed in as the new account ══════════\n`);
    code = run('modules/flow', {
      ...process.env,
      [`${envName}_EMAIL`]: last.email,
      [`${envName}_PASSWORD`]: password,
      ...(site ? { [`${envName}_BASE_URL`]: site } : {}),
    });
  }
} else {
  console.log('\nThe first-time flow did not pass, so the normal journey was not started. Fix the step that failed (see onboarding.md in the results folder) and run again.');
}
buildAllureReport(RUN_DIR, { open: false });
process.exit(code ?? 1);
