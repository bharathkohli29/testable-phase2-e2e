import { chromium, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { ROOT } from '../paths';
import { loadInput, loadCases } from '../excel/readInput';
import { CaseHandler, executeCase } from './registerCases';
import { clearAllBlockers } from './blockers';
import { refreshResults } from '../reporting/resultsWorkbook';
import { apiGet, tenantOf } from '../pages/runApi';
import { InputConfig, TestCaseRow } from '../types';

import { RepoPage } from '../../modules/repo/shared/RepoPage';
import { loginHandlers } from '../../modules/login/loginSteps';
import { devLoginSteps } from '../../modules/login/normal/devExtraSteps';
import { assistantSteps } from '../../modules/assistant/assistantSteps';
import { supportSteps } from '../../modules/support/supportSteps';
import { dashboardSteps } from '../../modules/dashboard/dashboardSteps';
import { accountSteps } from '../../modules/account/accountSteps';
import { redirectSteps } from '../../modules/redirects/redirectSteps';
import { confidenceSteps } from '../../modules/confidence/confidenceSteps';
import { graphSteps } from '../../modules/graph/graphSteps';
import { objectSteps } from '../../modules/object/objectSteps';
import { SettingsPage } from '../../modules/settings/SettingsPage';
import { settingsSteps } from '../../modules/settings/settingsSteps';
import { RepoFlowPage } from '../../modules/repoflow/RepoFlowPage';
import { repoFlowSteps } from '../../modules/repoflow/repoFlowSteps';

/**
 * THE DEV SUITE ORCHESTRATOR - runs config/modules.dev.json against the dev site (dev-app.testable.cloud) WITHOUT the
 * Playwright Test runner, because the point of this suite is to never block: a White Box run can take 25-110+ minutes
 * (seen live on dev, 17 Dec 2026), and nothing else in the suite should sit idle waiting for it.
 *
 * Three lanes (see config/modules.dev.json "lane" and the Dev Notes entry "Suite flow design: never block on a run"):
 *   LANE A (independent)   - runs immediately, one module after another, on its own browser tab. Never waits on a run.
 *   LANE B (run-starting)  - reaches the Run plan and (gated) presses Execute run; captures the run id from the address,
 *                            then hands off to the poller below and returns - it does not wait for the run itself.
 *   LANE C (run-dependent) - Confidence / Graph / Object cases. Queued until the poller (below) reports the run DONE.
 *
 * One browser, one signed-in context, two tabs (proven safe manually 17 Dec 2026 - see Dev Notes "Parallel modules (design)"
 * and case SET-DEV-013 / RF-DEV-030): tab A runs Lane A then Lane B; tab C is reserved for the poller and then Lane C.
 */

export type Lane = 'A' | 'B' | 'C';
export interface DevModuleConfig {
  key: string;
  lane: Lane;
  enabled: boolean;
  title: string;
  timeoutSec: number;
  sheet: string;
  tag: string;
}

export function loadDevModules(file = path.resolve(ROOT, 'config/modules.dev.json')): DevModuleConfig[] {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { modules: DevModuleConfig[] };
  return raw.modules;
}

export interface RunDevSuiteOptions {
  /** Module keys to run (config/modules.dev.json "key"). Empty/undefined = every enabled module. */
  modules?: string[];
  /** Future use: filter by a tag/label instead of a module key. Currently the same as "modules". */
  tags?: string[];
  env?: string;
  /** Allow the Sign up module (never creates an account even when allowed - see modules/signup). */
  allowSignup?: boolean;
  /** Allow Lane B to press "Execute run" (a real pipeline run; also needs ALLOW_EXECUTE_RUN=Y on the Input sheet). */
  allowRun?: boolean;
  headless?: boolean;
  /** Minutes to wait for a started run before giving up (STALLED). Falls back to the Input sheet's EXECUTION_WAIT_MIN, then 60. */
  waitMinutes?: number;
  log?: (line: string) => void;
}

type PollState = { kind: 'QUEUED' } | { kind: 'RUNNING'; completed: number; total: number } | { kind: 'DONE' } | { kind: 'FAILED'; reason: string } | { kind: 'STALLED' };

/** The poller contract (see Dev Notes): never trust the "time left" estimate - only the API's phase and task counts. */
async function pollRun(page: Page, runId: string, waitMinutes: number, log: (s: string) => void): Promise<PollState> {
  const tenant = await tenantOf(page, 60_000);
  if (!tenant) return { kind: 'FAILED', reason: 'tenant id could not be read from the page\'s own requests' };
  const deadline = Date.now() + waitMinutes * 60_000;
  let lastCompleted = -1;
  let lastProgressAt = Date.now();
  while (Date.now() < deadline) {
    const r = await apiGet(page, `/views-api/v1/runs/${runId}/summary?tenant_id=${tenant}`).catch(() => ({ status: 0, json: null, ms: 0 }));
    if (r.status === 200 && r.json) {
      const j = r.json as Record<string, unknown>;
      const phase = String(j.phase ?? '');
      const completed = Number(j.completed_tasks ?? NaN);
      const total = Number(j.total_tasks ?? NaN);
      if (phase === 'completed') return { kind: 'DONE' };
      if (phase === 'failed' || phase === 'error') return { kind: 'FAILED', reason: `run API reports phase "${phase}"` };
      if (Number.isFinite(completed) && completed !== lastCompleted) { lastCompleted = completed; lastProgressAt = Date.now(); }
      log(`  … poll: phase=${phase || '?'} tasks=${Number.isFinite(completed) ? completed : '?'}/${Number.isFinite(total) ? total : '?'}`);
      if (Date.now() - lastProgressAt > 20 * 60_000) return { kind: 'STALLED' };
    }
    await page.waitForTimeout(30_000);
  }
  return { kind: 'STALLED' };
}

/** Runs every (run=true) row of `sheet` whose id has a handler, on `page`, using `createPage` for the page object. */
async function runSheet<P>(opts: { page: Page; input: InputConfig; sheet: string; handlers: Record<string, CaseHandler<P>>; createPage: (page: Page, input: InputConfig) => P; log: (s: string) => void }): Promise<void> {
  const { page, input, sheet, handlers, createPage, log } = opts;
  let rows: TestCaseRow[];
  try {
    rows = loadCases(sheet);
  } catch (e) {
    log(`  ⚠ ${sheet}: could not read the sheet (${(e as Error).message}) - module skipped`);
    return;
  }
  const pg = createPage(page, input);
  for (const row of rows) {
    if (!row.run) continue;
    const handler = handlers[row.id];
    const outcome = await executeCase<P>({ sheet, subModule: row.subModule, row, handler, page, pg, input, deferRefresh: true });
    const icon = outcome.result === 'PASS' ? '✔' : outcome.result === 'FAIL' ? '✘' : '⏭';
    log(`  ${icon} ${sheet}/${row.id}  ${row.name}  [${outcome.result}]`);
  }
}

const LOGIN_HANDLERS: Record<string, CaseHandler<RepoPage>> = {
  ...Object.fromEntries([...loginHandlers.preAuth, loginHandlers.signIn, ...loginHandlers.afterAuth, ...loginHandlers.atEnd].map((x) => [x.id, x.handler])),
  ...devLoginSteps,
};

export async function runDevSuite(opts: RunDevSuiteOptions = {}): Promise<void> {
  const log = opts.log ?? ((s: string) => console.log(s));
  if (opts.env) process.env.TEST_ENV = opts.env;
  process.env.DEV_ALLOW_RUN = opts.allowRun ? 'Y' : 'N';

  clearAllBlockers();
  const input = loadInput();
  const waitMinutes = opts.waitMinutes ?? Number(input.get('EXECUTION_WAIT_MIN') || 60);
  const all = loadDevModules();
  const wanted = opts.modules?.length ? new Set(opts.modules) : undefined;
  const selected = all.filter((m) => m.enabled && (!wanted || wanted.has(m.key)) && (m.key !== 'signup' || opts.allowSignup));

  log(`Dev suite: ${selected.length} module(s) selected - ${selected.map((m) => m.key).join(', ') || '(none)'}`);
  const laneA = selected.filter((m) => m.lane === 'A');
  const laneB = selected.filter((m) => m.lane === 'B');
  const laneC = selected.filter((m) => m.lane === 'C');

  const browser = await chromium.launch({ headless: opts.headless ?? input.headless });
  const context = await browser.newContext({ viewport: input.headless ? { width: 1920, height: 1080 } : null });
  const pageA = await context.newPage();
  const pageC = await context.newPage();

  const laneAPromise = (async () => {
    for (const mod of laneA) {
      log(`\n████ LANE A: ${mod.title} ████`);
      switch (mod.tag) {
        case 'login': await runSheet({ page: pageA, input, sheet: mod.sheet, handlers: LOGIN_HANDLERS, createPage: (p, i) => new RepoPage(p, i.baseUrl), log }); break;
        case 'assistant': await runSheet({ page: pageA, input, sheet: mod.sheet, handlers: assistantSteps, createPage: (p, i) => new RepoPage(p, i.baseUrl), log }); break;
        case 'settings': await runSheet({ page: pageA, input, sheet: mod.sheet, handlers: settingsSteps, createPage: (p, i) => new SettingsPage(p, i), log }); break;
        case 'support': await runSheet({ page: pageA, input, sheet: mod.sheet, handlers: supportSteps, createPage: (p, i) => new RepoPage(p, i.baseUrl), log }); break;
        case 'dashboard': await runSheet({ page: pageA, input, sheet: mod.sheet, handlers: dashboardSteps, createPage: (p, i) => new RepoPage(p, i.baseUrl), log }); break;
        case 'account': await runSheet({ page: pageA, input, sheet: mod.sheet, handlers: accountSteps, createPage: (p, i) => new RepoPage(p, i.baseUrl), log }); break;
        case 'redirects': await runSheet({ page: pageA, input, sheet: mod.sheet, handlers: redirectSteps, createPage: (p, i) => new RepoPage(p, i.baseUrl), log }); break;
        default: log(`  ⚠ no handler map wired for module "${mod.key}" yet - every case reports "Not automated yet"`);
          await runSheet({ page: pageA, input, sheet: mod.sheet, handlers: {}, createPage: (p, i) => new RepoPage(p, i.baseUrl), log });
      }
      await refreshResults(input.writeResultsToInput).catch((e) => log(`  ⚠ results workbook not updated: ${(e as Error).message}`));
    }
    log('\n── Lane A finished ──');
  })();

  const laneBAndC = (async () => {
    let runInfo: { runId: string; repositoryId: string; projectId: string; branch: string } | undefined;
    for (const mod of laneB) {
      log(`\n████ LANE B: ${mod.title} ████`);
      const pg = new RepoFlowPage(pageA, input); // Lane B shares tab A's sequence (runs after Lane A, same tab)
      await runSheet({ page: pageA, input, sheet: mod.sheet, handlers: repoFlowSteps, createPage: () => pg, log });
      await refreshResults(input.writeResultsToInput).catch(() => undefined);
      runInfo = pg.runInfoFromUrl();
    }
    if (!runInfo) {
      log('\nLane B did not start or reuse a run (Execute run was not allowed, or no Lane B module was selected) - Lane C is skipped.');
      return;
    }
    log(`\nLane B captured run ${runInfo.runId} (branch ${runInfo.branch}). Handing off to the poller on the second tab; Lane A keeps working.`);
    const confidenceUrl = `${input.baseUrl}/confidence-engine?pillar=engine&mode=whitebox&from=ea&runId=${runInfo.runId}&repositoryId=${runInfo.repositoryId}&projectId=${runInfo.projectId}&branch=${encodeURIComponent(runInfo.branch)}`;
    await pageC.goto(confidenceUrl).catch(() => undefined);
    const state = await pollRun(pageC, runInfo.runId, waitMinutes, log);
    if (state.kind !== 'DONE') {
      log(`\nRun did not finish in time: ${state.kind}${'reason' in state ? ` (${state.reason})` : ''}. Lane C cases are marked Skipped; Lane A's work is kept.`);
      return;
    }
    log('\nRun DONE - releasing Lane C.');
    await pageC.reload().catch(() => undefined);
    for (const mod of laneC) {
      log(`\n████ LANE C: ${mod.title} ████`);
      const handlers = mod.tag === 'confidence' ? confidenceSteps : mod.tag === 'graph' ? graphSteps : objectSteps;
      await runSheet({ page: pageC, input, sheet: mod.sheet, handlers, createPage: (p, i) => new RepoPage(p, i.baseUrl), log });
      await refreshResults(input.writeResultsToInput).catch(() => undefined);
    }
    log('\n── Lane B/C finished ──');
  })();

  await Promise.all([laneAPromise, laneBAndC]);
  await refreshResults(input.writeResultsToInput).catch(() => undefined);
  await context.close();
  await browser.close();
  log('\n══════════ DEV SUITE DONE ══════════');
}
