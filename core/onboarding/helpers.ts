import type { Frame, Locator, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { EVIDENCE_DIR } from '../paths';
import { obj } from '../keywords/obj';
import { attachFile } from '../reporting/trace';

/** The first VISIBLE match of an object in the page or in any of its frames (Stripe and similar pages draw their fields inside frames). */
export async function findVisible(page: Page, key: string, ...args: Array<string | number>): Promise<Locator | undefined> {
  const scopes: Array<Page | Frame> = [page, ...page.frames().filter((f) => f !== page.mainFrame())];
  for (const s of scopes) {
    try {
      const l = obj(s, key, ...args).first();
      if (await l.isVisible({ timeout: 500 }).catch(() => false)) return l;
    } catch { /* an entry that cannot be built for this scope */ }
  }
  return undefined;
}

/**
 * Stops and asks a person to do something the script cannot (a two-factor code, clicking the link in a mailbox the script cannot read).
 * The browser must be visible: the Playwright Inspector opens and the run carries on when "Resume" is pressed. A banner on the page says what to do.
 */
export async function waitForPerson(page: Page, headless: boolean, what: string): Promise<void> {
  console.log(`\n  ⏸  A PERSON IS NEEDED: ${what}\n     Do it in the browser, then press "Resume" in the Playwright Inspector window.\n`);
  if (headless) throw new Error(`A person is needed (${what}) but the browser is hidden (HEADLESS = Y). Run again with HEADLESS = N, or set up the automatic way.`);
  await page.evaluate((msg) => {
    const d = document.createElement('div');
    d.setAttribute('data-onboarding-banner', '1');
    d.textContent = `TESTABLE QA SCRIPT - ${msg}  (then press Resume in the Playwright Inspector)`;
    d.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147483647;background:#b45309;color:#fff;font:600 14px sans-serif;padding:8px 12px';
    document.body?.appendChild(d);
  }, what).catch(() => undefined);
  // eslint-disable-next-line playwright/no-page-pause -- the pause IS the feature: a person has to act in the browser here
  await page.pause();
  await page.evaluate(() => document.querySelectorAll('[data-onboarding-banner]').forEach((e) => e.remove())).catch(() => undefined);
}

/** A screenshot of the current page into the evidence folder and into the Allure report. Never throws. */
export async function shot(page: Page, name: string): Promise<string | undefined> {
  try {
    const dir = path.join(EVIDENCE_DIR, 'onboarding');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    await attachFile(name, file, 'image/png').catch(() => undefined);
    return path.relative(path.dirname(EVIDENCE_DIR), file).replace(/\\/g, '/');
  } catch {
    return undefined;
  }
}
