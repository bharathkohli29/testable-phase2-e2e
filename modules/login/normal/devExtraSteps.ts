import { expect } from '@playwright/test';
import { obj } from '../../../core/keywords/obj';
import { CaseHandler } from '../../../core/runner/registerCases';
import { RepoPage } from '../../repo/shared/RepoPage';
import { open } from '../../flow/ui';

/**
 * DEV-only login page cases (dev-app.testable.cloud shows a few things the QA login page does not).
 * Verified live 17 Dec 2026 (Dev Notes, "Verified on dev"). Nothing is submitted; only the page's own elements are read.
 */
export const devLoginSteps: Record<string, CaseHandler<RepoPage>> = {
  'LOGIN-DEV-001': async ({ page, input, check, snap }) => {
    await open(page, input, '/auth/login');
    const headline = obj(page, 'login.dev.heading.know-whats-ready-to-ship');
    await check('The product-highlights panel is shown with the headline "Know what\'s ready to ship."', () => expect(headline).toBeVisible({ timeout: 20_000 }));
    await snap('Product highlights panel on the dev login page', headline);
  },

  'LOGIN-DEV-002': async ({ page, input, check, snap }) => {
    await open(page, input, '/auth/login');
    const link = obj(page, 'login.dev.link.docs-and-support');
    await check('A "Docs and support" link is shown and points at /docs', async () => {
      await expect(link).toBeVisible({ timeout: 20_000 });
      await expect(link).toHaveAttribute('href', /\/docs/i);
    });
    await snap('Docs and support link', link);
  },

  'LOGIN-DEV-003': async ({ page, input, check, note, snap }) => {
    await open(page, input, '/auth/login');
    const version = obj(page, 'login.dev.text.version');
    const support = obj(page, 'login.dev.button.support');
    await check('A version label ("v1.x.x") is shown on the login page', () => expect(version).toBeVisible({ timeout: 20_000 }));
    await check('A "Support" button with a chat widget is shown on the login page', () => expect(support).toBeVisible());
    note(`Version read: ${(await version.first().innerText().catch(() => '')).trim() || '(not read)'}`);
    await snap('Version label and Support button', [version, support]);
  },
};
