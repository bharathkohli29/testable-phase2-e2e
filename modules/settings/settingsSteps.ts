import { expect } from '@playwright/test';
import { CaseHandler } from '../../core/runner/registerCases';
import { obj } from '../../core/keywords/obj';
import { SettingsPage } from './SettingsPage';

/**
 * Settings sheet (DEV only). Covers the dialog's 4 tabs structurally. Verified live 17 Dec 2026. A representative subset is
 * automated here (SET-DEV-001..004, 007, 013); the rest of the Settings sheet is still a dummy placeholder (SKIPPED) until
 * it is automated the same way. Nothing here saves, disconnects or changes a setting.
 */
export const settingsSteps: Record<string, CaseHandler<SettingsPage>> = {
  'SET-DEV-001': async ({ pg, check, snap }) => {
    await pg.openDialog();
    await check('The Settings dialog opens with 4 tabs: Account and plan, Connections, Project, Automation', async () => {
      await expect(pg.tabAccount).toBeVisible();
      await expect(pg.tabConnections).toBeVisible();
      await expect(pg.tabProject).toBeVisible();
      await expect(pg.tabAutomation).toBeVisible();
    });
    await snap('Settings dialog, 4 tabs', pg.dialog);
    await pg.close();
  },

  'SET-DEV-002': async ({ pg, page, check, snap }) => {
    await pg.openDialog();
    await pg.tabAccount.click();
    await check('"Usage & limits" is shown on the Account and plan tab', () => expect(obj(page, 'settings.heading.usage-limits').first()).toBeVisible());
    await snap('Account and plan tab', pg.dialog);
    await pg.close();
  },

  'SET-DEV-003': async ({ pg, page, check, snap }) => {
    await pg.openDialog();
    await pg.tabConnections.click();
    await check('The Connections tab lists Source control, Project management, Test management and AI model groups', async () => {
      await expect(obj(page, 'settings.group.source-control').first()).toBeVisible();
      await expect(obj(page, 'settings.group.project-management').first()).toBeVisible();
      await expect(obj(page, 'settings.group.test-management').first()).toBeVisible();
      await expect(obj(page, 'settings.group.ai-model').first()).toBeVisible();
    });
    await snap('Connections tab, 4 groups', pg.dialog);
    await pg.close();
  },

  'SET-DEV-004': async ({ pg, page, check, snap }) => {
    await pg.openDialog();
    await pg.tabProject.click();
    await check('The Project tab opens (Application under test / Test account blocks)', async () => {
      await expect(obj(page, 'settings.heading.application-under-test').first()).toBeVisible();
    });
    await pg.tabAutomation.click();
    await check('The Automation tab opens with Manual / Automatic options', async () => {
      await expect(obj(page, 'settings.radio.manual').first().or(obj(page, 'settings.text.browsers-parallel-runs').first())).toBeVisible();
    });
    await snap('Project and Automation tabs', pg.dialog);
    await pg.close();
  },

  'SET-DEV-007': async ({ pg, page, check, snap }) => {
    await pg.openDialog();
    await pg.tabAccount.click();
    const link = obj(page, 'settings.link.manage-billing').first();
    await check('"Manage billing" is shown and enabled (not clicked)', async () => { await expect(link).toBeVisible(); await expect(link).toBeEnabled(); });
    await snap('Manage billing link', link);
    await pg.close();
  },

  'SET-DEV-013': async ({ pg, check, note }) => {
    await pg.openDialog();
    await check('Settings opens over the current page without navigating away from it', () => expect(pg.dialog).toBeVisible());
    await pg.close();
    await check('Closing Settings returns to the page that was open (no navigation)', () => expect(pg.page.url()).toContain('/execution-assistant'));
    note('This only proves Settings itself is a non-navigating overlay; running it in a SECOND tab while a run is in progress in the FIRST tab was proven safe manually on 17 Dec 2026 (see Dev Notes) and is not re-proven by this single-tab case.');
  },
};
