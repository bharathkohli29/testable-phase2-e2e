import { chromium, Locator, Page } from '@playwright/test';
import { loadInput } from '../core/excel/readInput';
import { credentialFromEnv } from '../core/env';
import { obj } from '../core/keywords/obj';
import { findVisible } from '../core/onboarding/helpers';
import { loadOnboarding, readState } from '../core/onboarding/config';
import { registerSecretValues } from '../core/secrets';

/**
 * npm run check:locators - opens the Register page, the sign-in page and (with the saved account) the Billing page, and checks that every button /
 * field the first-time flow uses there can be FOUND. It creates no account, subscribes to nothing and presses nothing except the sign-in button.
 */
let bad = 0;
async function expectFound(page: Page, label: string, key: string, ...args: string[]): Promise<void> {
  let n = 0;
  let l: Locator;
  try { l = obj(page, key, ...args); n = await l.count().catch(() => 0); } catch (e) { bad += 1; console.log(`  ✘ ${label}  [${key}]  cannot be built: ${(e as Error).message.split('\n')[0]}`); return; }
  const vis = await l.first().waitFor({ state: 'visible', timeout: 10_000 }).then(() => true).catch(() => false);
  if (vis) console.log(`  ✔ ${label}  [${key}]  found${n > 1 ? ` (${n} matches, the first is used)` : ''}`);
  else { bad += 1; console.log(`  ✘ ${label}  [${key}]  NOT FOUND or not visible`); }
}

async function main(): Promise<void> {
  const input = loadInput();
  const cfg = loadOnboarding();
  const site = cfg.siteUrl || input.baseUrl;
  const password = credentialFromEnv('ONBOARD_PASSWORD') ?? '';
  const email = readState().last?.email ?? '';
  registerSecretValues([email, password]);
  const browser = await chromium.launch({ headless: input.headless });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
  page.setDefaultTimeout(15_000);
  try {
    console.log(`\nRegister page  ${site}${cfg.paths.register}`);
    await page.goto(site + cfg.paths.register);
    await expectFound(page, 'heading "Create Account"', 'onboarding.heading.create-account');
    await expectFound(page, 'account type', 'onboarding.select.account-type');
    await obj(page, 'onboarding.select.account-type').first().selectOption(cfg.account.type).catch(() => undefined);
    if (cfg.account.type === 'organisation') await expectFound(page, 'organization name', 'onboarding.field.org-name');
    await expectFound(page, 'full name', 'onboarding.field.full-name');
    await expectFound(page, 'work email', 'onboarding.field.work-email');
    await expectFound(page, 'password', 'onboarding.field.password');
    await expectFound(page, 'Create Account button (not pressed)', 'onboarding.button.create-account');

    console.log(`\nSign-in page  ${site}${cfg.paths.login}`);
    await page.goto(site + cfg.paths.login);
    await expectFound(page, 'e-mail / username', 'shell.css.emailorusername');
    await expectFound(page, 'password', 'shell.css.password');
    await expectFound(page, 'sign-in button', 'shell.css.button-type-submit');

    if (email && password) {
      console.log('\nBilling page (signing in with the saved account)');
      await obj(page, 'shell.css.emailorusername').first().fill(email);
      await obj(page, 'shell.css.password').first().fill(password);
      await obj(page, 'shell.css.button-type-submit').first().click();
      await page.waitForURL((u) => !/\/auth\/login/i.test(u.pathname), { timeout: 45_000 }).catch(() => undefined);
      console.log(`  (the site opened ${new URL(page.url()).pathname})`);
      if (new URL(page.url()).pathname.startsWith(cfg.paths.billing)) {
        await obj(page, 'onboarding.heading.activate').first().waitFor({ state: 'visible', timeout: 40_000 }).catch(() => undefined); // the page loads its data after sign-in
        await expectFound(page, 'heading "Activate Testable"', 'onboarding.heading.activate');
        await expectFound(page, '"Billing to"', 'onboarding.text.billing-to');
        await expectFound(page, `plan name ${cfg.plan}`, 'onboarding.text.plan-name', cfg.plan);
        await expectFound(page, `Subscribe to ${cfg.plan} (not pressed)`, 'onboarding.button.subscribe', cfg.plan);
        await expectFound(page, 'Stripe note', 'onboarding.text.stripe-note');
        await expectFound(page, 'terms note', 'onboarding.text.terms-note');
        if (process.argv.includes('--stripe')) {
          console.log('\nStripe checkout (a TEST checkout is opened; nothing is typed or paid)');
          await obj(page, 'onboarding.button.subscribe', cfg.plan).first().click();
          await page.waitForURL(/checkout\.stripe\.com/i, { timeout: 60_000 }).catch(() => undefined);
          if (!/\/cs_test_/.test(page.url())) { bad += 1; console.log('  ✘ the checkout is not a Stripe sandbox (no cs_test_ in the address) - stopped'); }
          else {
            await page.waitForTimeout(4000);
            const check = async (label: string, found: boolean): Promise<void> => { if (found) console.log(`  ✔ ${label}  found`); else { bad += 1; console.log(`  ✘ ${label}  NOT FOUND`); } };
            await check('card number', !!(await findVisible(page, 'stripe.field.card-number')));
            await check('expiry', !!(await findVisible(page, 'stripe.field.expiry')));
            await check('name on card [stripe.field.name]', !!(await findVisible(page, 'stripe.field.name')) || await page.getByLabel(/name on card/i).first().isVisible({ timeout: 800 }).catch(() => false) || await page.getByPlaceholder(/first and last name|full name/i).first().isVisible({ timeout: 800 }).catch(() => false));
            await check('Subscribe button', !!(await findVisible(page, 'stripe.button.subscribe')));
            const link = await findVisible(page, 'stripe.text.test-code-hint', cfg.stripe.linkCode);
            console.log(link ? '  ℹ the page asks for the Link code' : '  ℹ the page does not ask for the Link code');
          }
        }
      } else console.log('  (not on Billing: the account is already active, so the Billing locators were not checked)');
    } else console.log('\n(no saved account / ONBOARD_PASSWORD: the Billing page was not checked)');
  } finally {
    await browser.close();
  }
  console.log(bad ? `\n✘ ${bad} locator(s) not found - see above (objects/onboarding.json).` : '\n✔ every locator on these pages was found.');
  process.exit(bad ? 1 : 0);
}
main().catch((e) => { console.error(`\n✘ ${(e as Error).message}`); process.exit(1); });
