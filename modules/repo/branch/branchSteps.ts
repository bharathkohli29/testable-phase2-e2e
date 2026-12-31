import { expect } from '@playwright/test';
import { BlockingFailure } from '../../../core/runner/checks';
import { CaseHandler } from '../../../core/runner/registerCases';
import { inputs } from '../../flow/helpers';
import { RepoPage, ci, esc, has } from '../shared/RepoPage';
import { obj as locatorOf } from '../../../core/keywords/obj';

import { expected as expectedOf } from '../../../core/keywords/expected';
/**
 * Steps 4-5 of the journey: the repository's Configure card (summary, branch chips, "Choose a branch" dialog, triggers),
 * "Choose another", and finally "Confirm repository" (which opens the Coverage preview + Review branches).
 * Each step carries on from the page the previous step left behind.
 */
export const branchSteps: Record<string, CaseHandler<RepoPage>> = {
  'REPO-BRN-001': async (ctx) => {
    const { snap, pg, check, note } = ctx;
    const { repo } = inputs(ctx, { repo: true });
    await check('"Branches & triggers" summary card is shown', () => expect(pg.summaryCard).toBeVisible());
    const name = repo.split('/').pop() ?? repo;
    await check(`Summary Repository is "${repo}"`, () => expect(pg.summaryValue('Repository')).toContainText(expectedOf('repo.text.by-pattern-name', name)));
    await check('Summary shows a Default branch', () => expect(pg.summaryValue('Default branch')).not.toHaveText(''));
    await check('Summary shows Branches available as a number', () => expect(pg.summaryValue('Branches available')).toHaveText(expectedOf('repo.text.by-pattern')));
    await check('"Confirm repository" is shown', () => expect(pg.confirmRepo).toBeVisible());
    await check('"Choose another" is shown and enabled', () => expect(pg.chooseAnother).toBeEnabled());
    await snap('Branches & triggers summary card', pg.summaryCard);
    note(`Chips: ${(await pg.chips.allInnerTexts()).map((t) => t.trim()).join(' | ')}`);
  },

  'REPO-BRN-002': async (ctx) => {
    const { snap, pg, check, note } = ctx;
    const defaultChip = locatorOf(pg.page, 'repo.radio.default').last(); // last = the newest Configure card in the chat
    await check('Branch chips are offered (radio buttons)', () => expect(pg.chips.last()).toBeVisible());
    await check('One chip is marked "default"', () => expect(defaultChip).toBeVisible());
    await check('The default branch is the selected one at first', () => expect(defaultChip).toBeChecked());
    await snap('Branch chips with the default branch selected', defaultChip);
    await check('"+N branches" opens more', () => expect(pg.moreBranches).toBeVisible());
    await check('The chip of the default branch is the one named in the summary', async () => {
      const def = (await pg.summaryValue('Default branch').innerText()).trim();
      await expect(pg.chip(def)).toBeVisible();
    });
    note(`More button: ${(await pg.moreBranches.innerText().catch(() => '')).trim()}`);
  },

  'REPO-BRN-003': async (ctx) => {
    const { snap, pg, check } = ctx;
    const available = (await pg.summaryValue('Branches available').innerText()).trim();
    await pg.openBranchDialog();
    await check('"Choose a branch" title is shown', () => expect(locatorOf(pg.branchDialog, 'repo.text.choose-a-branch').first()).toBeVisible());
    await check('It says "Select one branch to monitor · N available"', () => expect(locatorOf(pg.branchDialog, 'repo.text.select-one-branch-to-monitor-availab').first()).toBeVisible());
    await check('It has a "Search branches…" box', () => expect(pg.branchSearch).toBeVisible());
    await check(`The count in the chooser matches "Branches available" (${available})`, () =>
      expect(locatorOf(pg.branchDialog, 'repo.text.by-select-one-branch-to-monitor-a', available).first()).toBeVisible());
    await check('The default branch is ticked and tagged "default"', async () => {
      await expect(locatorOf(pg.branchDialog, 'repo.text.default').first()).toBeVisible();
      // the rows may be radio buttons or checkboxes
      await expect(locatorOf(pg.branchDialog, 'repo.radio.item').or(locatorOf(pg.branchDialog, 'repo.checkbox.item')).first()).toBeChecked();
    });
    await check('Footer shows "<branch> selected"', () => expect(locatorOf(pg.branchDialog, 'repo.text.selected').first()).toBeVisible());
    await check('"Done" is shown', () => expect(pg.branchDone).toBeVisible());
    await snap('"Choose a branch" dialog is open', pg.branchDialog);
  },

  'REPO-BRN-004': async (ctx) => {
    const { snap, pg, check } = ctx;
    const { branch } = inputs(ctx, { branches: 1 });
    await pg.openBranchDialog(); // (re)open: BRN-003 left it open or closed
    await pg.branchSearch.fill(branch);
    await check(`Searching "${branch}" lists the branch`, () => expect(locatorOf(pg.branchDialog, 'repo.text.by-branch', branch).first()).toBeVisible({ timeout: 15_000 }));
    await snap('Branch search result in the dialog', pg.branchDialog);
  },

  'REPO-BRN-005': async (ctx) => {
    const { snap, pg, data, check } = ctx;
    const fake = data.fake_branch || 'zz-no-such-branch-xyz';
    await pg.openBranchDialog();
    await pg.branchSearch.fill(fake);
    await check(`Searching "${fake}" shows "No branches match …"`, () => expect(locatorOf(pg.branchDialog, 'repo.text.no-branches-match').first()).toBeVisible());
    await snap('"No branches match" message', locatorOf(pg.branchDialog, 'repo.text.no-branches-match').first());
    await pg.branchSearch.fill(''); // leave the list clean for the next step
  },

  'REPO-BRN-006': async (ctx) => {
    const { snap, pg, check } = ctx;
    const { branch } = inputs(ctx, { branches: 1 });
    await ctx.step(`"${branch}" is searched, ticked and Done is pressed`, () => pg.selectBranchViaDialog(branch));
    await check('Dialog closes after Done', () => expect(pg.branchDialog).toBeHidden());
    await check(`"${branch}" is the selected branch`, () => pg.expectBranchSelected(branch));
    await snap('Selected branch on the Configure card', pg.chip(branch).or(pg.summaryCard).first());
  },

  'REPO-BRN-007': async (ctx) => {
    const { snap, pg, check } = ctx;
    const { branch } = inputs(ctx, { branches: 1 });
    await ctx.step(`Branch "${branch}" is selected`, () => pg.selectBranch(branch));
    await check('Triggers "On push" and "On PR merge" are shown', async () => {
      await expect(pg.onPush).toBeVisible();
      await expect(pg.onPrMerge).toBeVisible();
    });
    await check('"On push" is ticked by default', () => expect(pg.onPush).toHaveAttribute('aria-pressed', expectedOf('repo.attr.true')));
    await check('"On PR merge" can be ticked', () => pg.ensurePrMergeTicked());
    await check('Both triggers can be selected together ("On push" and "On PR merge" are both ticked)', async () => {
      await expect(pg.onPush).toHaveAttribute('aria-pressed', expectedOf('repo.attr.true'));
      await expect(pg.onPrMerge).toHaveAttribute('aria-pressed', expectedOf('repo.attr.true'));
    });
    await snap('Both triggers ticked', [pg.onPush, pg.onPrMerge]);
    // "On PR merge" instead of "On push": untick On push, look, then put it back so the rest of the journey is unchanged
    await pg.onPush.click().catch(() => undefined);
    await check('"On PR merge" can be selected instead of "On push" (unticking "On push" leaves "On PR merge" ticked)', async () => {
      await expect(pg.onPush).toHaveAttribute('aria-pressed', expectedOf('repo.attr.false'));
      await expect(pg.onPrMerge).toHaveAttribute('aria-pressed', expectedOf('repo.attr.true'));
    });
    if ((await pg.onPush.getAttribute('aria-pressed').catch(() => 'true')) !== 'true') await pg.onPush.click().catch(() => undefined);
    await check('"On push" is ticked again at the end (nothing was changed for the next steps)', async () => {
      await expect(pg.onPush).toHaveAttribute('aria-pressed', expectedOf('repo.attr.true'));
      await expect(pg.onPrMerge).toHaveAttribute('aria-pressed', expectedOf('repo.attr.true'));
    });
  },

  'REPO-BRN-008': async (ctx) => {
    const { snap, pg, check, note } = ctx;
    const { branch, branch2: configuredBranch2 } = inputs(ctx, { branches: 1 });
    let branch2 = configuredBranch2;

    // If only 1 branch was provided in input, find and click any available other branch from the UI
    if (!branch2) {
      // 1. Check existing radio chips on the Configure card
      const availableChips = await pg.chips.evaluateAll((radios) =>
        radios.map((r) => ((r.textContent || (r as HTMLInputElement).value || r.getAttribute('aria-label') || '').replace(/\s*default\s*$/i, '').trim()))
      ).catch(() => []);

      const altChip = availableChips.find((c) => c && c.toLowerCase() !== branch.toLowerCase());
      if (altChip) {
        branch2 = altChip;
      }

      // 2. If no alternate branch chip is visible on the card, check the "Choose a branch" dialog
      if (!branch2 && (await pg.moreBranches.isVisible().catch(() => false))) {
        await pg.openBranchDialog();
        const dialogBranches = await locatorOf(pg.branchDialog, 'repo.css.role-radio-role-checkbox-label').evaluateAll((els) =>
          els.map((el) => (el.textContent || '').replace(/\s*default\s*$/i, '').trim())
        ).catch(() => []);

        const altDialog = dialogBranches.find((b) => {
          const clean = b.split(/[\r\n\t]+/)[0]?.trim() || '';
          return clean && clean.toLowerCase() !== branch.toLowerCase() && !/choose|select|search|available|done/i.test(clean);
        });

        if (altDialog) {
          branch2 = altDialog.split(/[\r\n\t]+/)[0]?.trim();
        }
        await pg.branchDone.click().catch(() => undefined);
      }

      note(branch2
        ? `Only 1 branch was provided in input ("${branch}"). Auto-selected available branch "${branch2}" to validate branch switching.`
        : `Only 1 branch was provided in input and no secondary branch was found in the repository.`
      );
    }

    if (!branch2) {
      ctx.skip('Repository only has 1 branch available; branch switcher cannot be tested.');
      return;
    }

    await ctx.step(`Select "${branch}"`, () => pg.selectBranch(branch));
    await check(`Change the selection to "${branch2}"`, () => pg.selectBranch(branch2));
    await check(`"${branch2}" is the selected branch and "${branch}" is not`, async () => {
      await pg.expectBranchSelected(branch2);
      // the first branch may not be one of the chips shown; when it is, it must not be ticked any more
      if (await pg.chip(branch).isVisible().catch(() => false)) await expect(pg.chip(branch)).not.toBeChecked();
    });
    await snap('Newly selected branch', pg.chip(branch2).or(pg.chips.last()).first());
    await pg.selectBranch(branch).catch(() => undefined); // go back to the branch the rest of the journey uses
  },

  'REPO-BRN-011': async (ctx) => {
    const { snap, pg, page, check } = ctx;
    const { repo, branch } = inputs(ctx, { repo: true, branches: 1 });
    await pg.chooseAnother.click();
    await check('The "GitHub connected" card is shown again', () => expect(locatorOf(page, 'repo.text.github-connected').last()).toBeVisible({ timeout: 15_000 }));
    await check('The table says "Showing 5 of N repositories"', () => expect(locatorOf(page, 'repo.text.showing-of-repositories').last()).toBeVisible());
    await check('The "Search all repositories…" box is shown', () => expect(pg.inlineSearch).toBeVisible());
    await check('The table of repositories is shown (repositories with their Public / Private visibility)', async () =>
      expect(await locatorOf(page, 'repo.text.public-private-internal').count()).toBeGreaterThanOrEqual(1));
    const listed = await locatorOf(page, 'repo.text.by-repo', repo.split('/').pop() as string).last().isVisible().catch(() => false);
    ctx.note(listed ? `"${repo}" is one of the 5 listed rows.` : `"${repo}" is not among the 5 listed rows (the list shows only the first 5 of all repositories; the search box and "View all" reach the rest).`);
    await check('"View all N repositories" is shown', () => expect(pg.viewAll).toBeVisible());
    await snap('Repository table ("Showing 5 of N repositories")', locatorOf(page, 'repo.text.showing-of-repositories').last());
    // go back to the Configure card so the journey can continue
    await ctx.step(`Choose "${repo}" again`, () => pg.chooseRepo(repo));
    await ctx.step(`Select "${branch}" again`, () => pg.selectBranch(branch));
  },

  'REPO-BRN-009': async (ctx) => {
    const { snap, pg, page, check, note } = ctx;
    const { branch } = inputs(ctx, { branches: 1 });
    await check(`Branch "${branch}" is selected`, () => pg.selectBranch(branch));
    await check('"On PR merge" is ticked', () => pg.ensurePrMergeTicked());
    // a late re-draw of the card could undo the tick: tick again (polling, no fixed wait) just before Confirm
    await pg.ensurePrMergeTicked().catch(() => undefined);
    note(`Just before Confirm: "On push" ${await pg.onPush.getAttribute('aria-pressed') === 'true' ? 'ticked' : 'NOT ticked'}, "On PR merge" ${await pg.onPrMerge.getAttribute('aria-pressed') === 'true' ? 'ticked' : 'NOT ticked'}.`);
    await check('"Confirm repository" is enabled', () => expect(pg.confirmRepo).toBeEnabled());
    ctx.focus(pg.confirmRepo.or(pg.reviewBranches).or(locatorOf(page, 'repo.text.configure-repository').last())); // if Review branches does not appear, the picture shows the Confirm card (not the top of the page)
    await ctx.step('The "Review branches" card appears after Confirm', () => pg.confirmAndWaitForReview()); // refused / timeout => blocks the rest
    // the site must continue with the branch that was chosen (not silently with the default branch)
    await check(`The "Review branches" card names the chosen branch "${branch}"`, () =>
      expect(page.getByText(/Review\s+branches/i).last().locator('xpath=ancestor::*[.//button[normalize-space()="Continue"]][1]')).toContainText(branch, { timeout: 15_000 }));
    await snap('Review branches card after Confirm repository', pg.reviewBranches);
  },

  'REPO-BRN-010': async (ctx) => {
    const { snap, pg, data, check, note } = ctx;
    const minutes = Number(data.wait_min || 5);
    try {
      await pg.waitForContinueEnabled(minutes);
    } catch (e) {
      throw new BlockingFailure('plan', `The review did not finish, so "Continue" cannot be used: ${(e as Error).message}`);
    }
    await check('"Continue" is enabled', () => expect(pg.continueBtn).toBeEnabled());
    await ctx.step('"Continue" is clicked and the Run plan opens', () => pg.continueAndWaitForPlan());
    await snap('Run plan opened after Continue', locatorOf(pg.page, 'repo.text.run-plan').last());
    note('The Run plan itself is checked by the "Plan" sheet. "Execute run" is never clicked.');
  },
};
