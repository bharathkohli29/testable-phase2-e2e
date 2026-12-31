import { Page } from '@playwright/test';
import { obj } from '../../core/keywords/obj';
import { InputConfig } from '../../core/types';
import { RepoPage } from '../repo/shared/RepoPage';

/**
 * Drives the dev site from the Execution Assistant home to a built Run plan, and (gated) presses Execute run.
 * Verified live on dev-app.testable.cloud 17 Dec 2026 (see input/testable-dev-input.xlsx, sheet "Repo Flow", and Dev Notes).
 * Wraps RepoPage (modules/repo/shared/RepoPage.ts) and reuses its proven navigation methods - the dev app is the same
 * product as QA, so signInAndOpenHome / chooseRepo / openConfigure / selectBranch / confirmAndWaitForReview /
 * continueAndWaitForPlan should all work unchanged. Only the Execute step is new here, because dev showed a refusal
 * ("Only the tenant current repository and branch can start a customer run") that QA's EXE-001 does not have to handle.
 * This is the LANE B driver used by core/runner/devOrchestrator.ts: it does NOT wait for the run to finish - once Execute
 * run is pressed and the run id is read from the address, it hands off to the orchestrator's poller and returns.
 */
export class RepoFlowPage {
  readonly repo: RepoPage;
  readonly page: Page;

  constructor(page: Page, public input: InputConfig) {
    this.page = page;
    this.repo = new RepoPage(page, input.baseUrl);
  }

  /** Signs in (if not already) and brings the browser to a built Run plan (Confirm -> Review -> Continue -> Plan). */
  async reachRunPlan(): Promise<void> {
    const repoName = this.input.get('REPO').trim();
    const branch = this.input.get('BRANCHES').split(',')[0]?.trim() ?? '';
    await this.repo.signInAndOpenHome(this.input.email, this.input.password);
    await this.repo.openRepoDialog();
    await this.repo.chooseRepo(repoName);
    await this.repo.openConfigure(repoName);
    if (branch) await this.repo.selectBranch(branch);
    await this.repo.confirmAndWaitForReview();
    await this.repo.continueAndWaitForPlan();
  }

  /** Reads {runId, repositoryId, projectId, branch} from the address once Execute has opened the Confidence Engine. */
  runInfoFromUrl(): { runId: string; repositoryId: string; projectId: string; branch: string } | undefined {
    const u = new URL(this.page.url());
    const runId = u.searchParams.get('runId') ?? '';
    const repositoryId = u.searchParams.get('repositoryId') ?? '';
    const projectId = u.searchParams.get('projectId') ?? '';
    const branch = u.searchParams.get('branch') ?? '';
    return runId && repositoryId ? { runId, repositoryId, projectId, branch } : undefined;
  }

  /**
   * Presses "Execute run" on the built Run plan. If the site refuses because the repo/branch pair is not the tenant's
   * current pair (seen live on dev: "Only the tenant current repository and branch can start a customer run"), it
   * retries ONCE by refreshing the repository list and re-confirming - the same recovery that worked manually on
   * 17 Dec 2026. Reuses the execution.* objects (already proven on the Execution sheet's EXE-001).
   */
  async executeRun(): Promise<'started' | 'reused' | 'refused'> {
    const execute = obj(this.page, 'execution.button.execute-run').last();
    await execute.waitFor({ state: 'visible', timeout: 30_000 });
    await execute.click();
    const refused = this.page.getByText(/only the tenant current repository and branch/i).first();
    const underway = obj(this.page, 'execution.text.white-box-analysis-is-underway-for').last();
    const earlier = obj(this.page, 'execution.text.run-finished-run-complete-execution').last();
    const which = await Promise.race([
      refused.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'refused' as const),
      underway.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'started' as const),
      earlier.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'reused' as const),
    ]).catch(() => undefined);
    if (which !== 'refused') return which ?? 'refused';
    // Recover once: refresh the repository list, re-pick the same repo/branch, re-confirm, try Execute again.
    const repoName = this.input.get('REPO').trim();
    const branch = this.input.get('BRANCHES').split(',')[0]?.trim() ?? '';
    await this.repo.openRepoDialog();
    const refresh = this.page.getByRole('button', { name: /refresh/i }).first();
    if (await refresh.isVisible().catch(() => false)) await refresh.click();
    await this.repo.chooseRepo(repoName);
    await this.repo.openConfigure(repoName);
    if (branch) await this.repo.selectBranch(branch);
    await this.repo.confirmAndWaitForReview();
    await this.repo.continueAndWaitForPlan();
    await execute.click();
    const which2 = await Promise.race([
      underway.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'started' as const),
      earlier.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'reused' as const),
    ]).catch(() => undefined);
    return which2 ?? 'refused';
  }
}
