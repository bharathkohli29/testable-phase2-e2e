import { expect, Page, test as base } from '@playwright/test';
import { allure } from 'allure-playwright';
import * as fs from 'fs';
import * as path from 'path';
import { loadInput } from '../../core/excel/readInput';
import { credentialFromEnv } from '../../core/env';
import { RECORDS_DIR, RUN_DIR, EVIDENCE_DIR } from '../../core/paths';
import { loadCases } from '../../core/excel/readInput';
import { registerSecretValues, scrub } from '../../core/secrets';
import { obj } from '../../core/keywords/obj';
import { expected, listOf } from '../../core/keywords/expected';
import { attachText } from '../../core/reporting/trace';
import { cleanError, explain } from '../../core/runner/checks';
import { describeLink, extractCode, extractVerifyLink, graphConfigFromEnv, GraphMailbox } from '../../core/mail/verifyMail';
import { fillStamp, loadOnboarding, markDone, markUsed, OnboardingConfig, pickEmail, readState, resumable, StepKey } from '../../core/onboarding/config';
import { findVisible, shot, waitForPerson } from '../../core/onboarding/helpers';
import type { InputConfig } from '../../core/types';

/**
 * THE FIRST-TIME ACCOUNT FLOW (npm run test:onboarding).
 * What a brand-new customer does, in the order the site expects it:
 *   sign up -> verify the e-mail -> sign in (the first sign-in opens Billing) -> pick the plan -> Stripe checkout (sandbox only)
 *   -> Execution Assistant -> connect GitHub -> the repository list is synced.
 * After this the account behaves like any existing one, and the normal journey (npm test) carries on from "Change repository / branch".
 * Everything that can change is outside this file: the order and the settings in config/onboarding.json, the buttons in objects/onboarding.json,
 * the texts in expected/onboarding.json. A step that fails stops the steps after it (they are shown as SKIPPED with the reason), because each
 * step needs the one before it.
 */
class SkipStep extends Error {}

interface Ctx {
  page: Page;
  input: InputConfig;
  cfg: OnboardingConfig;
  site: string;
  email: string;
  password: string;
  orgName: string;
  headless: boolean;
  signupAt: number;
  info: Record<string, string>;
  resumed: boolean;
  done: string[];
}

type Handler = (c: Ctx) => Promise<string | void>;
const nap = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const body = (p: Page) => p.locator('body');
const secs = (n: number): number => n * 1000;

// ───────────────────────────────────────────────────────────── what went wrong, in detail (printed in the terminal)
let doing = '';
const at = (what: string): void => { doing = what; console.log(`   · ${what}`); };
const consoleErrors: string[] = [];
const netProblems: string[] = [];
const keep = (list: string[], line: string, max: number): void => { list.push(line); if (list.length > max) list.shift(); };
const safeUrl = (u: string): string => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return u.slice(0, 80); } };

function hintFor(key: string, reason: string, net: string[]): string {
  const all = `${reason}\n${net.join('\n')}`;
  if (key === 'signup' && /HTTP (400|409|422)|\b(400|409|422)\b/.test(all)) return 'The site refused the sign-up. Most likely this e-mail already has an account (or the password/name is not accepted). Use another address in "emails".';
  if (/\b429\b/.test(all)) return 'Too many requests (HTTP 429). Wait a few minutes before the next run.';
  if (key === 'verify' && /No mail|did not reach/i.test(reason)) return 'No verification mail arrived. Run "npm run mail:check" (does the mailbox read work?), then check the mailbox for the mail by hand. The account IS created: the next run carries on from the verify step.';
  if (/Mail\.Read|admin consent|403/.test(all) && key !== 'signup') return 'The Microsoft app may lack Mail.Read with admin consent for this mailbox. Run "npm run mail:check".';
  if (key === 'verify' && /NOT opened|host/i.test(reason)) return 'The mail link points to a host that is not in mail.allowedHosts (config/onboarding.json). Add it only if it is the Testable site.';
  if (key === 'stripe') return 'Open the screenshot 59-stripe-stuck.png / 99-stripe-FAILED.png in evidence/onboarding: Stripe probably shows a screen the script does not know yet (a different button or field name: objects/onboarding.json, keys stripe.*).';
  if (key === 'github') return 'GitHub may be asking for 2FA or a device check: run with HEADLESS = N and complete it when the banner appears.';
  if (/Timeout|not visible|waiting for/i.test(reason)) return 'The screen did not show what the script expects. Compare the screenshot with objects/onboarding.json / expected/onboarding.json (the site wording or a button may have changed).';
  return 'See the reason, the page text and the network lines above.';
}

async function diagnose(c: Ctx, key: string, title: string, e: unknown, shotFile?: string): Promise<string> {
  const page = c.page;
  const lines: string[] = [];
  const safe = async <T>(f: () => Promise<T>, d: T): Promise<T> => { try { return await f(); } catch { return d; } };
  const reason = scrub(explain(e));
  const text = await safe(() => page.locator('body').innerText({ timeout: 3000 }), '(page text could not be read)');
  const alerts = await safe(() => page.locator('[role=alert], [role=status], .toast, .Toastify, [class*=error i]').allInnerTexts(), [] as string[]);
  lines.push(`FAILED STEP : ${title}`);
  lines.push(`WHAT IT WAS DOING : ${doing || '(start of the step)'}`);
  lines.push(`REASON : ${reason}`);
  lines.push(`RAW ERROR : ${scrub(String((e as Error)?.message ?? e).split('\n').filter(Boolean).slice(0, 3).join(' | ').slice(0, 400))}`);
  lines.push(`PAGE : ${safeUrl(page.url())}  |  title: ${await safe(() => page.title(), '?')}`);
  if (alerts.filter(Boolean).length) lines.push(`MESSAGES ON THE PAGE : ${scrub(alerts.filter(Boolean).slice(0, 5).join(' / ').slice(0, 400))}`);
  lines.push(`VISIBLE TEXT (first 500 characters) : ${scrub(text.replace(/\s+/g, ' ').slice(0, 500))}`);
  if (consoleErrors.length) lines.push(`BROWSER ERRORS (last ${Math.min(5, consoleErrors.length)}) :\n    ` + consoleErrors.slice(-5).map((x) => scrub(x)).join('\n    '));
  if (netProblems.length) lines.push(`NETWORK PROBLEMS (last ${Math.min(8, netProblems.length)}) :\n    ` + netProblems.slice(-8).join('\n    '));
  if (shotFile) lines.push(`SCREENSHOT : ${shotFile}`);
  lines.push(`HINT : ${hintFor(key, reason, netProblems)}`);
  if (key !== 'signup' && (readState().last?.done ?? []).includes('signup')) lines.push(`ACCOUNT : ${scrub(c.email)} was created already. The next run CONTINUES with this account (no new account is used). To force a new one: set ONBOARD_NEW=Y.`);
  return lines.join('\n');
}

// ───────────────────────────────────────────────────────────── the steps
const settings: Handler = async (c) => {
  const problems: string[] = [];
  if (!c.password) problems.push('ONBOARD_PASSWORD is empty in .env (the password of the new account)');
  if (!c.email) problems.push('no sign-up address (ONBOARD_EMAIL in .env, or "emails" in config/onboarding.json)');
  if (problems.length) throw new Error(problems.join('; '));
  const g = graphConfigFromEnv();
  if (!g && c.headless) throw new Error('The browser is hidden (HEADLESS = Y) and the Graph settings are not in .env, so nobody can click the verification link. Set GRAPH_* in .env or HEADLESS = N.');
  if (!c.resumed && c.cfg.steps.some((s) => s.key === 'signup' && s.enabled) && readState().used.some((e) => e.toLowerCase() === c.email.toLowerCase())) {
    throw new Error(`${scrub(c.email)} already has an account made by an earlier run that is finished (see .state/onboarding.json). An address can be used for ONE sign-up: put a NEW address in ONBOARD_EMAIL (.env).`);
  }
  if (g && !c.resumed) {
    at('checking that the mailbox can be read (BEFORE an account is created)');
    await new GraphMailbox(g).newest(c.email, 1); // fails here with a clear message instead of after the sign-up
  }
  const mode = graphConfigFromEnv() ? 'Microsoft Graph (automatic)' : 'a person clicks the link (GRAPH_* are not in .env)';
  return `Site ${c.site}; account type ${c.cfg.account.type}; plan ${c.cfg.plan}; verification mail: ${mode}; browser ${c.headless ? 'hidden' : 'visible'}`;
};

const signup: Handler = async (c) => {
  const { page, cfg } = c;
  at(`opening ${c.site + cfg.paths.register}`);
  await page.goto(c.site + cfg.paths.register);
  await expect(obj(page, 'onboarding.heading.create-account').first()).toBeVisible({ timeout: secs(30) });
  at('filling the sign-up form');
  await obj(page, 'onboarding.select.account-type').first().selectOption(cfg.account.type);
  if (cfg.account.type === 'organisation') await obj(page, 'onboarding.field.org-name').first().fill(c.orgName);
  await obj(page, 'onboarding.field.full-name').first().fill(cfg.account.fullName);
  await obj(page, 'onboarding.field.work-email').first().fill(c.email);
  await obj(page, 'onboarding.field.password').first().fill(c.password);
  await shot(page, '10-signup-form');
  c.signupAt = Date.now();
  const sent = page.waitForResponse((r) => /\/auth\/register/i.test(r.url()) && r.request().method() === 'POST', { timeout: secs(cfg.waitSec.register) });
  await obj(page, 'onboarding.button.create-account').first().click();
  at('pressing Create Account and waiting for the register request');
  const r = await sent;
  if (!r.ok()) throw new Error(`Sign-up was refused (HTTP ${r.status()}): ${scrub((await r.text().catch(() => '')).slice(0, 200))}`);
  markUsed(c.email, undefined, c.orgName, cfg.account.fullName); // the organization name is saved, so a resumed run looks for exactly the name that was typed
  markDone('signup');
  await expect(obj(page, 'onboarding.heading.check-email').first()).toBeVisible({ timeout: secs(30) });
  await expect(body(page)).toContainText(expected('onboarding.text.check-email'));
  await expect(body(page)).toContainText(new RegExp(c.email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')); // the site shows the address in lower case
  await shot(page, '11-check-your-email');
  return `Account created (HTTP ${r.status()}); "Check your email" is shown for the address`;
};

const verify: Handler = async (c) => {
  const { page, cfg } = c;
  const graph = graphConfigFromEnv();
  if (!graph) {
    await waitForPerson(page, c.headless, `open the mailbox of the sign-up address, click "${cfg.mail.linkText}" in the newest mail "${cfg.mail.subject}"`);
    await page.goto(c.site + cfg.paths.login);
    return 'A person clicked the link (Graph is not set up).';
  }
  const clickTest = process.env.ONBOARD_CLICK_TEST?.toUpperCase() === 'Y'; // TEST ONLY: take the newest verification mail of any age and only show that the link is opened
  if (clickTest) console.log('   ⚠ CLICK TEST: the newest verification mail of ANY age is used, only to show that the link is found and opened.');
  const mailbox = c.email; /* the verification mail lands in the SIGN-UP address's own mailbox */
  at(`waiting up to ${cfg.mail.waitSec}s for the verification mail in ${mailbox}`);
  const found = await new GraphMailbox(graph).waitForMatch(
    mailbox,
    { from: cfg.mail.from, subject: cfg.mail.subject, to: clickTest ? undefined : cfg.mail.matchRecipient ? c.email : undefined, since: clickTest ? new Date(0) : new Date(c.signupAt - 120_000) },
    secs(cfg.mail.waitSec),
  );
  if (!found) {
    let seen = '';
    try {
      const last = await new GraphMailbox(graph).newest(mailbox, 5);
      seen = last.length ? ` The 5 newest mails in that inbox are: ${last.map((m) => `[${m.received} from ${m.from}: "${m.subject}"]`).join(' ')}` : ' The inbox is EMPTY: the site\'s mail did not land in this mailbox (wrong or non-receiving address?).';
    } catch { /* the list is only a help */ }
    throw new Error(`No mail from ${cfg.mail.from} with "${cfg.mail.subject}" reached the mailbox ${mailbox} within ${cfg.mail.waitSec}s.${seen}`);
  }
  const link = extractVerifyLink(found.html, cfg.mail.linkText, [new URL(c.site).hostname, ...cfg.mail.allowedHosts]);
  c.info.verifyLink = describeLink(link);
  at(`opening the verification link (${c.info.verifyLink})`);
  await page.goto(link);
  await page.waitForLoadState('domcontentloaded').catch(() => undefined);
  await nap(2500);
  const answer = scrub((await page.locator('body').innerText({ timeout: 5000 }).catch(() => '')).replace(/\s+/g, ' ').slice(0, 160));
  console.log(`   · the link was OPENED. The site answered at ${safeUrl(page.url())}: "${answer}"`);
  if (clickTest) {
    await shot(page, '19-click-test');
    throw new Error(`CLICK TEST: the verification link from the mail (received ${found.received}) was found and opened. The site showed: "${answer}". Stopping here on purpose (the account was not changed if the link had expired).`);
  }
  try {
    await expect(obj(page, 'onboarding.heading.email-verified').first()).toBeVisible({ timeout: secs(30) });
    await expect(body(page)).toContainText(expected('onboarding.text.email-verified'));
    await shot(page, '20-email-verified');
    await obj(page, 'onboarding.button.continue').first().click();
    // after "Continue" the site sends a verified user to the sign-in page, or straight to Billing when it already signed the user in
    await page.waitForURL(/\/(auth\/login|billing|execution-assistant)/i, { timeout: secs(30) });
  } catch (e) {
    // the site itself showed "Email Verified!" (read above) but the tab/browser went away: the account IS verified, so come back and sign in with a new tab
    const gone = page.isClosed() || /closed/i.test((e as Error).message);
    if (!gone || !/email verified|verified successfully/i.test(answer)) throw e;
    const ctx = page.context();
    let np = await ctx.newPage().catch(() => undefined);
    if (!np) { const br = ctx.browser(); np = await (await br?.newContext({ viewport: c.headless ? { width: 1920, height: 1080 } : null }).catch(() => undefined))?.newPage().catch(() => undefined); }
    if (!np) throw new Error('The browser was closed while the script was working (the site had already shown "Email Verified!", so the account IS verified). Something outside the script closed it: keep the window open and do not run another test run at the same time. Run again: it continues from sign-in.');
    np.setDefaultTimeout(15_000);
    c.page = np;
    console.log('   ⚠ the browser tab was closed after "Email Verified!"; opened a new one. Next step signs in with the same account.');
  }
  markDone('verify');
  return `Mail found (received ${found.received}); the link at ${c.info.verifyLink} verified the account`;
};

const login: Handler = async (c) => {
  const { page, cfg } = c;
  const signedIn = (): boolean => /\/(billing|execution-assistant)/i.test(new URL(page.url()).pathname);
  if (signedIn()) return `Already signed in after the verification; the site is on ${new URL(page.url()).pathname}`;
  if (!/\/auth\/login/i.test(new URL(page.url()).pathname)) await page.goto(c.site + cfg.paths.login);
  if (signedIn()) return `Already signed in; the site is on ${new URL(page.url()).pathname}`;
  at('signing in with the new account');
  await obj(page, 'shell.css.emailorusername').first().fill(c.email);
  await obj(page, 'shell.css.password').first().fill(c.password);
  await shot(page, '30-sign-in');
  await obj(page, 'shell.css.button-type-submit').first().click();
  await page.waitForURL((u) => !/\/auth\/login/i.test(u.pathname), { timeout: secs(45) });
  await shot(page, '31-after-sign-in');
  return `Signed in; the site opened ${new URL(page.url()).pathname}`;
};

const billing: Handler = async (c) => {
  const { page, cfg } = c;
  const here = new URL(page.url()).pathname;
  if (!here.startsWith(cfg.paths.billing)) throw new SkipStep(`The first sign-in opened ${here}, not ${cfg.paths.billing}: the account is already active, so there is nothing to buy.`);
  at('checking the Billing page');
  await expect(obj(page, 'onboarding.heading.activate').first()).toBeVisible({ timeout: secs(cfg.waitSec.billing) });
  await expect(body(page)).toContainText(expected('onboarding.text.billing-intro'));
  await expect(obj(page, 'onboarding.text.billing-to').first()).toBeVisible();
  await expect(body(page)).toContainText(cfg.account.fullName);
  if (cfg.account.type === 'organisation') await expect(body(page)).toContainText(c.orgName);
  await obj(page, 'onboarding.text.plan-name', cfg.plan).first().click();
  const subscribe = obj(page, 'onboarding.button.subscribe', cfg.plan).first();
  await expect(subscribe).toBeVisible();
  await expect(subscribe).toBeEnabled();
  await expect(obj(page, 'onboarding.text.stripe-note').first()).toBeVisible();
  await expect(obj(page, 'onboarding.text.terms-note').first()).toBeVisible();
  await shot(page, '40-billing-plan');
  await subscribe.click();
  await page.waitForURL(/checkout\.stripe\.com/i, { timeout: secs(60) });
  return `Plan "${cfg.plan}" chosen; the Stripe checkout opened`;
};

const stripe: Handler = async (c) => {
  const { page, cfg } = c;
  if (!/checkout\.stripe\.com/i.test(page.url())) throw new SkipStep('The Stripe checkout is not open (the Billing step did not start it).');
  if (!/\/cs_test_/.test(page.url())) throw new Error('This Stripe checkout is NOT a sandbox (its address has no cs_test_), so no card was typed.');
  const did = { code: false, card: false, subscribed: false };
  let captchas = 0;
  const deadline = Date.now() + secs(cfg.waitSec.stripe);
  while (Date.now() < deadline && /checkout\.stripe\.com/i.test(page.url())) {
    // 1. Stripe Link asks for a code; in the sandbox the page itself says which code to use.
    const hint = did.code ? undefined : await findVisible(page, 'stripe.text.test-code-hint', cfg.stripe.linkCode);
    if (hint) {
      await hint.locator('xpath=following::input[1]').click().catch(() => undefined);
      await page.keyboard.type(cfg.stripe.linkCode, { delay: 80 });
      did.code = true;
      await nap(1500);
      continue;
    }
    // 2. The card form.
    const number = did.card ? undefined : await findVisible(page, 'stripe.field.card-number');
    if (number) {
      at('Stripe: typing the test card');
      await number.click();
      await page.keyboard.type(cfg.stripe.card, { delay: 40 });
      const must = async (key: string, label: string) => {
        const f = await findVisible(page, key);
        if (!f) { await shot(page, `58-stripe-no-${label}`); throw new Error(`The Stripe "${label}" field was not found on the page (objects/onboarding.json, key ${key}). Nothing was submitted.`); }
        return f;
      };
      const expiry = await must('stripe.field.expiry', 'expiry');
      await expiry.fill(cfg.stripe.expiry);
      // The security code is the next box after the expiry. Typing into it with the keyboard works whatever the box is called or built from.
      at('Stripe: typing the security code');
      await page.keyboard.press('Tab');
      await page.keyboard.type(cfg.stripe.cvc, { delay: 60 });
      // The name on the card: typed, then READ BACK. Stripe redraws the form while it checks the card, so the first try can be lost.
      const nameText = cfg.account.fullName;
      let nameOk = false;
      for (let attempt = 1; attempt <= 4 && !nameOk; attempt += 1) {
        let nameBox = await findVisible(page, 'stripe.field.name');
        for (const alt of [page.getByLabel(/name on card/i), page.getByPlaceholder(/first and last name|full name/i), page.locator('#billingName')]) {
          if (nameBox) break;
          if (await alt.first().isVisible({ timeout: 500 }).catch(() => false)) nameBox = alt.first();
        }
        if (!nameBox) { await nap(800); continue; }
        at(`Stripe: typing the name on the card (try ${attempt})`);
        await nameBox.click().catch(() => undefined);
        await nameBox.fill(nameText).catch(() => undefined);
        if ((await nameBox.inputValue().catch(() => '')) !== nameText) {
          await nameBox.click().catch(() => undefined);
          await page.keyboard.press('Control+A').catch(() => undefined);
          await page.keyboard.type(nameText, { delay: 60 }).catch(() => undefined);
        }
        await nap(600);
        nameOk = (await nameBox.inputValue().catch(() => '')) === nameText;
      }
      if (!nameOk) {
        await shot(page, '58-stripe-no-name');
        throw new Error(`The name on the card could not be typed into the Stripe form (tried 4 times). Nothing was submitted. See 58-stripe-no-name.png (objects/onboarding.json, key stripe.field.name).`);
      }
      await shot(page, '50-stripe-card');
      did.card = true;
      await (await findVisible(page, 'stripe.button.continue'))?.click().catch(() => undefined);
      await nap(1500);
      continue;
    }
    // 2b. Stripe sometimes shows a captcha after Subscribe. The script never solves captchas: a person does, then presses Resume.
    if (captchas < 2 && (await page.locator('iframe[title*="hcaptcha challenge" i], iframe[title*="recaptcha challenge" i]').first().isVisible({ timeout: 300 }).catch(() => false))) {
      captchas += 1;
      await shot(page, '56-stripe-captcha');
      await waitForPerson(page, c.headless, 'solve the captcha shown on the Stripe page');
      continue;
    }
    // 3. The final button of the sandbox checkout.
    const pay = did.subscribed ? undefined : await findVisible(page, 'stripe.button.subscribe');
    if (pay && (await pay.isEnabled().catch(() => false))) {
      at('Stripe: pressing Subscribe');
      await shot(page, '51-stripe-subscribe');
      await pay.click();
      did.subscribed = true;
      await nap(4000);
      if (/checkout\.stripe\.com/i.test(page.url())) {
        const errs = (await page.locator('[role=alert], [class*=error i], [id*=error i]').allInnerTexts().catch(() => [] as string[])).map((x) => x.trim()).filter(Boolean);
        if (errs.length) { await shot(page, '57-stripe-rejected'); throw new Error(`Stripe did not accept the form: ${scrub(errs.slice(0, 4).join(' / '))}`); }
      }
      continue;
    }
    // 4. Nothing else to do but "Pay without Link" (once the code step is behind us).
    const without = did.code && !did.card ? await findVisible(page, 'stripe.link.pay-without-link') : undefined;
    if (without) { await without.click().catch(() => undefined); await nap(1500); continue; }
    await nap(1000);
  }
  if (/checkout\.stripe\.com/i.test(page.url())) {
    await shot(page, '59-stripe-stuck');
    throw new Error(`Still on the Stripe checkout after ${cfg.waitSec.stripe}s (code typed: ${did.code ? 'yes' : 'no'}, card typed: ${did.card ? 'yes' : 'no'}, Subscribe pressed: ${did.subscribed ? 'yes' : 'no'}).`);
  }
  await page.waitForURL((u) => u.pathname.startsWith(cfg.paths.assistant), { timeout: secs(cfg.waitSec.afterPayment) });
  await expect(obj(page, 'onboarding.text.know-before').first()).toBeVisible({ timeout: secs(30) });
  await shot(page, '52-after-payment');
  return `Paid in the Stripe sandbox (code ${did.code ? 'typed' : 'not asked'}, card ${did.card ? 'typed' : 'not asked'}); the Execution Assistant opened`;
};

const scm: Handler = async (c) => {
  const { page, cfg } = c;
  if (!new URL(page.url()).pathname.startsWith(cfg.paths.assistant)) await page.goto(c.site + cfg.paths.assistant);
  await expect(obj(page, 'onboarding.text.know-before').first()).toBeVisible({ timeout: secs(45) });
  await expect(body(page)).toContainText(expected('onboarding.text.know-before'));
  await expect(obj(page, 'onboarding.button.connect-repository').first()).toBeVisible();
  await shot(page, '60-assistant-first-time');
  await obj(page, 'onboarding.card.safe-deploy').first().click();
  await expect(obj(page, 'onboarding.text.which-scm').first()).toBeVisible({ timeout: secs(60) });
  await expect(body(page)).toContainText(expected('onboarding.text.which-scm'));
  await shot(page, '61-choose-provider');
  await obj(page, 'onboarding.card.github').first().click();
  await expect(body(page)).toContainText(expected('onboarding.text.read-only-hint'));
  await expect(obj(page, 'onboarding.text.not-connected').first()).toBeVisible();
  await obj(page, 'onboarding.button.connect-github').first().click();
  const dialog = obj(page, 'onboarding.dialog.connect-github').first();
  await expect(dialog).toBeVisible({ timeout: secs(30) });
  for (const permission of listOf('onboarding.list.permissions')) await expect(dialog).toContainText(permission);
  await expect(dialog).toContainText(expected('onboarding.text.read-only'));
  await shot(page, '62-github-permissions');
  await obj(page, 'onboarding.button.continue-to-github').first().click();
  return 'GitHub chosen; the permission list was checked (read-only); "Continue to GitHub" pressed';
};

const github: Handler = async (c) => {
  const { page, cfg } = c;
  const user = credentialFromEnv('GITHUB_EMAIL');
  const pass = credentialFromEnv('GITHUB_PASSWORD');
  registerSecretValues([user ?? '', pass ?? '']);
  const state = { signedIn: false, authorized: false, people: 0, codeTries: 0 };
  const start = Date.now();
  let onGithubSince = 0;
  for (;;) {
    const onGithub = /(^|\.)github\.com$/i.test(new URL(page.url()).hostname);
    if (!onGithub && (await obj(page, 'onboarding.text.github-connected').first().isVisible().catch(() => false))) break;
    if (onGithub) {
      onGithubSince ||= Date.now();
      const loginBox = await findVisible(page, 'github.field.login');
      if (loginBox && user && pass && !state.signedIn) {
        await loginBox.fill(user);
        await (await findVisible(page, 'github.field.password'))?.fill(pass);
        await (await findVisible(page, 'github.button.sign-in'))?.click();
        state.signedIn = true;
        await nap(3000);
        continue;
      }
      const second = await findVisible(page, 'github.text.second-step');
      const authorize = await findVisible(page, 'github.button.authorize');
      // GitHub asks for the code it e-mailed ("Please verify your device"): read it from the mailbox and type it. It is never printed.
      const cm = cfg.github.codeMail;
      const graph = graphConfigFromEnv();
      if (second && cm?.enabled && graph && state.codeTries < 2) {
        state.codeTries += 1;
        at(`GitHub asks for a verification code: looking for the newest mail "${cm.subject}" from ${cm.from} (up to ${cm.waitSec}s)`);
        const box = cm.mailbox || (credentialFromEnv('GITHUB_EMAIL') || '').trim() || c.email; /* GitHub mails the code to the GitHub account's own address */
        const mail = await new GraphMailbox(graph).waitForMatch(box, { from: cm.from, subject: cm.subject, since: new Date(onGithubSince - 90_000) }, secs(cm.waitSec)).catch((e) => { console.log(`   ⚠ the mailbox could not be read: ${scrub((e as Error).message).slice(0, 160)}`); return undefined; });
        const code = mail ? extractCode(mail.html) : undefined;
        if (code) {
          registerSecretValues([code]);
          const otp = await findVisible(page, 'github.field.otp');
          if (otp) await otp.fill(code); else await page.keyboard.type(code, { delay: 60 });
          console.log(`   · the code from the mail (received ${mail!.received}) was typed into GitHub`);
          await nap(1500);
          if (await findVisible(page, 'github.field.otp')) await page.keyboard.press('Enter').catch(() => undefined);
          await nap(3000);
          continue;
        }
        console.log(`   ⚠ no code mail found in ${box} (GitHub may mail another address): a person is needed`);
      }
      const mentionsTestable = /testable/i.test(await body(page).innerText().catch(() => ''));
      if (authorize && cfg.github.autoAuthorize && !state.authorized && mentionsTestable) {
        await shot(page, '70-github-authorize');
        await authorize.click();
        state.authorized = true;
        await nap(3000);
        continue;
      }
      const stuck = loginBox || second || (authorize && !state.authorized) || Date.now() - onGithubSince > 30_000;
      if (stuck && state.people < 3) {
        state.people += 1;
        await shot(page, `71-github-person-${state.people}`);
        await waitForPerson(page, c.headless, 'sign in to GitHub (code / device check included) and approve Testable, then come back to the Testable page');
        onGithubSince = Date.now();
        continue;
      }
    }
    if (Date.now() - start > (cfg.github.waitPersonMin + 2) * 60_000) {
      await shot(page, '79-github-stuck');
      throw new Error(`GitHub did not send the browser back to Testable within ${cfg.github.waitPersonMin + 2} minutes.`);
    }
    await nap(1500);
  }
  await expect(obj(page, 'onboarding.text.github-connected').first()).toBeVisible({ timeout: secs(cfg.waitSec.repoSync) });
  const synced = page.getByText(expected('onboarding.text.synced')).first();
  await expect(synced).toBeVisible({ timeout: secs(cfg.waitSec.repoSync) });
  const m = /Synced (\d+) repositories from ([^.\n]+)/i.exec(await synced.innerText());
  c.info.repositories = m?.[1] ?? '?';
  c.info.organization = m?.[2]?.trim() ?? '?';
  await shot(page, '72-github-connected');
  markDone('github');
  return `GitHub connected: ${c.info.repositories} repositories synced from ${c.info.organization}`;
};

const STEPS: Record<StepKey | 'settings', { title: string; run: Handler }> = {
  settings: { title: 'Settings and sign-up details', run: settings },
  signup: { title: 'Sign up (Register page → "Check your email")', run: signup },
  verify: { title: 'Verify the e-mail address', run: verify },
  login: { title: 'Sign in with the new account', run: login },
  billing: { title: 'Billing: choose the plan and subscribe', run: billing },
  stripe: { title: 'Stripe checkout (sandbox)', run: stripe },
  scm: { title: 'Execution Assistant: choose GitHub and connect', run: scm },
  github: { title: 'GitHub: authorize and wait for the repository sync', run: github },
};

// ───────────────────────────────────────────────────────────── the runner
const test = base.extend<object, { onboardingPage: Page }>({
  onboardingPage: [
    async ({ browser }, use) => {
      const input = loadInput();
      const context = await browser.newContext({ viewport: input.headless ? { width: 1920, height: 1080 } : null });
      const page = await context.newPage();
      page.on('console', (m) => { if (m.type() === 'error') keep(consoleErrors, m.text().slice(0, 200), 20); });
      page.on('pageerror', (er) => keep(consoleErrors, `page error: ${er.message.slice(0, 200)}`, 20));
      page.on('response', (r) => { if (r.status() >= 400 && !/\.(png|jpg|svg|ico|woff2?|css)(\?|$)/i.test(r.url())) keep(netProblems, `HTTP ${r.status()} ${r.request().method()} ${safeUrl(r.url())}`, 20); });
      page.on('requestfailed', (r) => keep(netProblems, `FAILED ${r.method()} ${safeUrl(r.url())} (${r.failure()?.errorText ?? '?'})`, 20));
      page.on('close', () => console.log(`   ⚠ [${new Date().toLocaleTimeString()}] the browser TAB was closed (by the site or by someone).`));
      browser.on('disconnected', () => console.log(`   ⚠ [${new Date().toLocaleTimeString()}] the whole BROWSER was closed or crashed.`));
      page.setDefaultTimeout(15_000);
      page.setDefaultNavigationTimeout(45_000);
      await use(page);
      await context.close();
    },
    { scope: 'worker' },
  ],
});
test.describe.configure({ mode: 'serial' });

interface Row { key: string; title: string; result: 'PASS' | 'FAIL' | 'SKIPPED'; seconds: number; detail: string; screenshot?: string }
const rows: Row[] = [];

test('First-time account: sign up → verify → sign in → billing → Stripe → connect GitHub', async ({ onboardingPage }) => {
  const input = loadInput();
  const cfg = loadOnboarding();
  test.setTimeout(cfg.totalMin * 60_000);
  const state = readState();
  const signupOn = cfg.steps.some((s) => s.key === 'signup' && s.enabled);
  const fromEnv = credentialFromEnv('ONBOARD_EMAIL');
  const resume = signupOn && process.env.ONBOARD_NEW?.toUpperCase() !== 'Y' ? resumable(state, fromEnv) : undefined;
  let email = '';
  try {
    email = resume ? resume.email : signupOn ? pickEmail(cfg, fromEnv, state) : fromEnv || state.last?.email || '';
  } catch (e) {
    console.log(`  ✘ ${(e as Error).message}`);
  }
  if (resume?.name) cfg.account.fullName = resume.name; // a resumed run checks the name that was typed at sign-up, not today's setting
  const password = credentialFromEnv('ONBOARD_PASSWORD') ?? '';
  registerSecretValues([email, password]);
  const c: Ctx = {
    page: onboardingPage, input, cfg, site: cfg.siteUrl || input.baseUrl, email, password,
    orgName: resume?.org || fillStamp(cfg.account.organizationName, resume ? new Date(resume.at) : new Date()) /* a resumed run uses the sign-up time, so the name matches the account */, headless: input.headless, signupAt: resume ? Date.parse(resume.at) : Date.now(), info: {}, resumed: !!resume, done: resume?.done ?? [],
  };
  await allure.epic('Testable QA - first-time account');
  await allure.feature('Sign up to connected repository');
  await allure.parameter('Site', c.site);
  await allure.parameter('Plan', cfg.plan);

  if (resume) console.log(`\n↻ CONTINUING with the account from the last run (${scrub(email)}); steps already done: ${resume.done.join(', ')}. (ONBOARD_NEW=Y makes a new one.)`);
  const order: Array<StepKey | 'settings'> = ['settings', ...cfg.steps.filter((s) => s.enabled).map((s) => s.key)];
  console.log(`\n████████████ FIRST-TIME ACCOUNT FLOW  (${order.length} steps) ████████████`);
  let stoppedBy = '';
  let n = 0;
  for (const key of order) {
    n += 1;
    const { title, run } = STEPS[key];
    console.log(`▶ [${n}/${order.length}] ${title}`);
    if (stoppedBy) {
      rows.push({ key, title, result: 'SKIPPED', seconds: 0, detail: `Not run: ${stoppedBy}` });
      console.log('   ⏭ SKIPPED');
      continue;
    }
    if (resume && (key === 'signup' || (key === 'verify' && c.done.includes('verify')))) {
      rows.push({ key, title, result: 'SKIPPED', seconds: 0, detail: 'Already done in the previous run.' });
      console.log('   ⏭ SKIPPED (already done in the previous run)');
      continue;
    }
    doing = '';
    const t0 = Date.now();
    let row!: Row;
    await test.step(title, async () => {
      try {
        const detail = (await run(c)) ?? '';
        row = { key, title, result: 'PASS', seconds: 0, detail: scrub(detail) };
      } catch (e) {
        if (e instanceof SkipStep) row = { key, title, result: 'SKIPPED', seconds: 0, detail: scrub(e.message) };
        else {
          row = { key, title, result: 'FAIL', seconds: 0, detail: scrub(explain(e)) };
          row.screenshot = await shot(c.page, `99-${key}-FAILED`);
          const block = await diagnose(c, key, title, e, row.screenshot);
          row.detail = block;
          console.log(`\n┌────────── WHY IT FAILED ──────────\n${block.split('\n').map((l) => '│ ' + l).join('\n')}\n└────────────────────────────────────`);
          await attachText(`${key} failure details`, block).catch(() => undefined);
          stoppedBy = `"${title}" failed (${scrub(cleanError(e)).slice(0, 160)})`;
        }
      }
      row.seconds = Math.round((Date.now() - t0) / 1000);
      await attachText(`${key} result`, `${row.result}: ${row.detail}`).catch(() => undefined);
      if (row.result === 'FAIL') throw new Error(row.detail);
    }).catch(() => undefined);
    rows.push(row);
    console.log(`   ${row.result === 'PASS' ? '✔ PASS' : row.result === 'FAIL' ? '✘ FAIL' : '⏭ SKIPPED'}  (${row.seconds}s)  ${row.detail}`);
  }

  // The rows of the Excel sheets that this flow really proves are marked with the step's result and its evidence picture.
  const by = (k: string): Row | undefined => rows.find((r) => r.key === k);
  const verdict = (...keys: string[]): 'PASS' | 'FAIL' | 'SKIPPED' => {
    const rs = keys.map(by);
    if (rs.some((r) => r?.result === 'FAIL')) return 'FAIL';
    return rs.every((r) => r?.result === 'PASS') ? 'PASS' : 'SKIPPED';
  };
  const covered: Array<{ sheet: string; id: string; keys: string[]; picture: string; what: string }> = [
    { sheet: 'Signup', id: 'SIGNUP-01', keys: ['signup', 'verify'], picture: '11-check-your-email', what: 'The Register form was sent and the "Check your email" screen shown for the address; the verification mail was received.' },
    { sheet: 'Login', id: 'EMAILVER-01', keys: ['verify', 'login'], picture: '20-email-verified', what: 'The link from the mail showed "Email Verified!"; the account then signed in and the site opened the product.' },
    { sheet: 'Account', id: 'BILLING-02', keys: ['stripe'], picture: '52-after-payment', what: 'Subscribe opened the Stripe sandbox; the test card was paid; the Execution Assistant opened (subscription active).' },
    { sheet: 'Repo', id: 'SCM-03', keys: ['github'], picture: '72-github-connected', what: 'GitHub was chosen and authorized for Testable; the site shows "GitHub connected" and the synced repositories.' },
  ];
  for (const cv of covered) {
    if (!cv.keys.every((k) => by(k))) continue; // a step that is not in this run: the row stays as it is
    try {
      const row = loadCases(cv.sheet).find((x) => x.id === cv.id);
      if (!row) continue;
      const result = verdict(...cv.keys);
      if (result === 'SKIPPED') continue;
      const failed = cv.keys.map(by).find((r) => r?.result === 'FAIL');
      const pic = path.join(EVIDENCE_DIR, 'onboarding', `${failed ? `99-${failed.key}-FAILED` : cv.picture}.png`);
      fs.mkdirSync(RECORDS_DIR, { recursive: true });
      fs.writeFileSync(path.join(RECORDS_DIR, `${cv.sheet}__${cv.id}.json`), JSON.stringify({
        sheet: cv.sheet, id: cv.id, subModule: row.subModule, result,
        actual: scrub(result === 'PASS' ? cv.what : `Failed in the first-time flow: ${failed?.detail ?? ''}`).slice(0, 3000),
        screenshot: fs.existsSync(pic) ? path.relative(RUN_DIR, pic).split(path.sep).join('/') : '',
        executedAt: new Date().toISOString(), durationMs: cv.keys.reduce((t, k) => t + (by(k)?.seconds ?? 0), 0) * 1000,
      }, null, 2));
      console.log(`   ↳ test case ${cv.id} (${cv.sheet}): ${result}`);
    } catch { /* the rows are a bonus: they never break the flow */ }
  }

  // Report files (nothing secret: the e-mail is masked, the link has no token).
  const report = { site: c.site, finishedAt: new Date().toISOString(), email: scrub(c.email), info: c.info, steps: rows };
  fs.writeFileSync(path.join(RUN_DIR, 'onboarding.json'), JSON.stringify(report, null, 2));
  const md = ['# First-time account flow', '', `Site: ${c.site}`, '', '| Step | Result | Seconds | What happened |', '|---|---|---|---|', ...rows.map((r) => `| ${r.title} | ${r.result} | ${r.seconds} | ${r.detail.replace(/\|/g, '/').replace(/\n/g, '<br>')} |`)].join('\n');
  fs.writeFileSync(path.join(RUN_DIR, 'onboarding.md'), md);
  await allure.description(md);
});

test('Summary (red when a step of the first-time flow failed)', async () => {
  const failed = rows.filter((r) => r.result === 'FAIL').map((r) => r.title);
  const count = (r: string): number => rows.filter((x) => x.result === r).length;
  console.log(`\n══════════ DONE: ${count('PASS')} passed, ${count('FAIL')} failed, ${count('SKIPPED')} skipped ══════════`);
  expect(failed, `Steps that failed: ${failed.join('; ')}`).toEqual([]);
});
