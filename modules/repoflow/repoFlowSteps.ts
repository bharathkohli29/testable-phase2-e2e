import { expect } from '@playwright/test';
import { CaseHandler } from '../../core/runner/registerCases';
import { obj } from '../../core/keywords/obj';
import { setBlocker } from '../../core/runner/blockers';
import { RepoFlowPage } from './RepoFlowPage';

/**
 * Repo Flow sheet (DEV only): Change repository dialog -> Configure -> Confirm -> Coverage preview -> Run plan -> Execute run.
 * Verified live on dev-app.testable.cloud 17 Dec 2026. A representative subset is automated here; the rest of the sheet is
 * still a dummy placeholder (SKIPPED) until it is automated the same way.
 * "Execute run" (RF-DEV-028) is also the LANE B case: core/runner/devOrchestrator.ts calls pg.reachRunPlan() / pg.executeRun()
 * itself (not only through this map) so it can hand off the run id to the poller without the rest of the suite waiting.
 */
export const repoFlowSteps: Record<string, CaseHandler<RepoFlowPage>> = {
  'RF-DEV-001': async ({ pg, check, snap }) => {
    await pg.repo.signInAndOpenHome(pg.input.email, pg.input.password);
    await pg.repo.openRepoDialog();
    await check('The "Change repository / branch" dialog opens with "1. Choose repository"', () =>
      expect(obj(pg.repo.dialog, 'repoflow.text.1-choose-repository').first()).toBeVisible());
    await snap('Change repository / branch dialog, step 1', pg.repo.dialog);
    await pg.page.keyboard.press('Escape').catch(() => undefined);
  },

  'RF-DEV-013': async ({ pg, check, note, snap }) => {
    await pg.repo.signInAndOpenHome(pg.input.email, pg.input.password);
    await pg.repo.openRepoDialog();
    const repoName = pg.input.get('REPO').trim();
    await pg.repo.chooseRepo(repoName);
    await pg.repo.openConfigure(repoName);
    await check('"Confirm repository" is shown after choosing a repository', () => expect(pg.repo.confirmRepo).toBeVisible({ timeout: 20_000 }));
    note('Confirm repository button is present (not clicked by this case).');
    await snap('Configure repository, before Confirm', pg.repo.confirmRepo);
    await pg.page.keyboard.press('Escape').catch(() => undefined);
  },

  'RF-DEV-017': async ({ pg, page, check, note, snap }) => {
    // Regression case for the suspected defect found 17 Dec 2026: the "Repository configuration" header stayed
    // "Not selected yet" even after Confirm repository. This case documents the CURRENT behaviour; it turns PASS
    // on its own once the dev team fixes the header (or FAILs again if it regresses).
    await pg.repo.signInAndOpenHome(pg.input.email, pg.input.password);
    await pg.repo.openRepoDialog();
    const repoName = pg.input.get('REPO').trim();
    await pg.repo.chooseRepo(repoName);
    await pg.repo.openConfigure(repoName);
    await pg.repo.confirmAndWaitForReview();
    const header = obj(page, 'repoflow.heading.repository-configuration').first();
    const stale = obj(page, 'repoflow.text.not-selected-yet').first();
    const staleShown = await stale.isVisible({ timeout: 15_000 }).catch(() => false);
    note(staleShown
      ? 'DEFECT still present: "Repository configuration" reads "Not selected yet" after Confirm repository (see Dev Notes, "Suspected defects found on dev", item 1).'
      : 'The header now shows the selected repository after Confirm - the defect noted 17 Dec 2026 appears to be fixed.');
    await check('After Confirm repository, the header no longer says "Not selected yet"', () => expect(stale).toHaveCount(0));
    await snap('Repository configuration header after Confirm', header);
  },

  'RF-DEV-025': async ({ pg, page, check, snap }) => {
    await pg.reachRunPlan();
    await check('The Run plan builds with "Saved your selection" and the 5 Analysis Axes', async () => {
      await expect(obj(page, 'repoflow.text.saved-your-selection').first()).toBeVisible({ timeout: 60_000 });
      await expect(obj(page, 'repoflow.text.analysis-axes').first()).toBeVisible();
    });
    await snap('Run plan built', obj(page, 'repoflow.heading.run-plan').first());
  },

  'RF-DEV-028': async (ctx) => {
    const { pg, input, check, note, snap, skip } = ctx;
    const allowRun = /^(y|yes|true|1)$/i.test((input.get('ALLOW_EXECUTE_RUN') || '').trim()) && /^(y|yes|true|1)$/i.test((process.env.DEV_ALLOW_RUN || '').trim());
    if (!allowRun) {
      const reason = 'ALLOW_EXECUTE_RUN is not Y on the Input sheet, or --allow-run was not passed to the dev suite - "Execute run" starts a real pipeline and uses an execution, so it was not clicked.';
      setBlocker('execute', ctx.row.id, reason);
      skip(reason);
    }
    await pg.reachRunPlan();
    const outcome = await pg.executeRun();
    await check('"Execute run" started a new run, reused an existing one, or was refused and recovered', () => expect(['started', 'reused']).toContain(outcome));
    const info = pg.runInfoFromUrl();
    note(`Execute run result: ${outcome}. ${info ? `Run id ${info.runId}, branch ${info.branch}.` : 'Run id not read from the address yet.'}`);
    await snap('After Execute run', pg.page.locator('body'));
  },
};
