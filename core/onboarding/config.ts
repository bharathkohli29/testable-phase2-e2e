import * as fs from 'fs';
import * as path from 'path';
import { ROOT } from '../paths';

export const STEP_KEYS = ['signup', 'verify', 'login', 'billing', 'stripe', 'scm', 'github'] as const;
export type StepKey = (typeof STEP_KEYS)[number];

export interface OnboardingConfig {
  siteUrl: string;
  paths: { register: string; login: string; billing: string; assistant: string };
  account: { type: 'organisation' | 'individual'; organizationName: string; fullName: string };
  emails: string[];
  plan: string;
  mail: { from: string; subject: string; linkText: string; matchRecipient: boolean; waitSec: number; allowedHosts: string[] };
  stripe: { card: string; expiry: string; cvc: string; linkCode: string };
  github: { autoAuthorize: boolean; waitPersonMin: number; codeMail?: { enabled: boolean; from: string; subject: string; waitSec: number; mailbox?: string } };
  waitSec: { register: number; billing: number; stripe: number; afterPayment: number; repoSync: number };
  totalMin: number;
  steps: Array<{ key: StepKey; enabled: boolean }>;
}

export const CONFIG_FILE = path.join(ROOT, 'config', 'onboarding.json');
export const STATE_FILE = path.join(ROOT, '.state', 'onboarding.json');

/** Card numbers that Stripe publishes for testing. Anything else is refused, so a real card can never end up in the settings. */
export const STRIPE_TEST_CARDS = new Set([
  '4242424242424242', '4000056655665556', '5555555555554444', '2223003122003222', '5200828282828210', '378282246310005', '6011111111111117', '3056930009020004', '4000000000000002',
]);

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** Reads and checks config/onboarding.json. Every problem is listed in plain words in ONE error. */
export function loadOnboarding(file: string = CONFIG_FILE): OnboardingConfig {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the file is checked field by field below
  let raw: Record<string, any>;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`config/onboarding.json cannot be read: ${(e as Error).message}`); }
  // The account details can live in .env (ONBOARD_ORG_NAME, ONBOARD_FULL_NAME); they win over the file.
  const envOrg = (process.env.ONBOARD_ORG_NAME || '').trim(), envName = (process.env.ONBOARD_FULL_NAME || '').trim();
  if (envOrg || envName) raw.account = { ...(raw.account ?? {}), ...(envOrg ? { organizationName: envOrg } : {}), ...(envName ? { fullName: envName } : {}) };
  const p: string[] = [];
  const need = (ok: boolean, msg: string): void => { if (!ok) p.push(msg); };
  need(typeof raw.siteUrl === 'string' && (raw.siteUrl === '' || /^https?:\/\/[^\s/]+$/.test(raw.siteUrl.replace(/\/+$/, ''))), '"siteUrl" must be empty or an address like https://qa-app.testable.cloud');
  for (const k of ['register', 'login', 'billing', 'assistant']) need(isStr(raw.paths?.[k]) && String(raw.paths[k]).startsWith('/'), `"paths.${k}" must start with /`);
  need(['organisation', 'individual'].includes(raw.account?.type), '"account.type" must be organisation or individual');
  need(isStr(raw.account?.organizationName) && isStr(raw.account?.fullName), '"account.organizationName" and "account.fullName" are needed');
  need(Array.isArray(raw.emails) && raw.emails.every((e: unknown) => typeof e === 'string' && /^[^@\s+]+@[^@\s]+\.[^@\s]+$/.test(e)), '"emails" must be a list of addresses without a + in them');
  need(isStr(raw.plan), '"plan" is needed (for example Basic)');
  need(isStr(raw.mail?.from) && isStr(raw.mail?.subject) && isStr(raw.mail?.linkText), '"mail.from", "mail.subject" and "mail.linkText" are needed');
  need(isNum(raw.mail?.waitSec), '"mail.waitSec" must be a number of seconds above 0');
  need(Array.isArray(raw.mail?.allowedHosts) && raw.mail.allowedHosts.every(isStr), '"mail.allowedHosts" must be a list of host names');
  need(STRIPE_TEST_CARDS.has(String(raw.stripe?.card ?? '').replace(/\s+/g, '')), '"stripe.card" must be one of Stripe\'s published TEST card numbers (for example 4242424242424242)');
  need(/^\d{2}\/\d{2}$/.test(String(raw.stripe?.expiry ?? '')) && /^\d{3,4}$/.test(String(raw.stripe?.cvc ?? '')), '"stripe.expiry" must look like 12/34 and "stripe.cvc" like 123');
  need(/^\d{6}$/.test(String(raw.stripe?.linkCode ?? '')), '"stripe.linkCode" must be 6 digits');
  need(typeof raw.github?.autoAuthorize === 'boolean' && isNum(raw.github?.waitPersonMin), '"github.autoAuthorize" must be true/false and "github.waitPersonMin" a number');
  for (const k of ['register', 'billing', 'stripe', 'afterPayment', 'repoSync']) need(isNum(raw.waitSec?.[k]), `"waitSec.${k}" must be a number of seconds above 0`);
  need(isNum(raw.totalMin), '"totalMin" must be a number of minutes above 0');
  const steps = Array.isArray(raw.steps) ? raw.steps : [];
  need(steps.length > 0, '"steps" must list at least one step');
  const seen = new Set<string>();
  for (const s of steps) {
    if (!STEP_KEYS.includes(s?.key)) p.push(`"steps": "${s?.key}" is not one of ${STEP_KEYS.join(', ')}`);
    else if (seen.has(s.key)) p.push(`"steps": "${s.key}" is listed twice`);
    else seen.add(s.key);
    if (typeof s?.enabled !== 'boolean') p.push(`"steps": "${s?.key}" needs enabled = true or false`);
  }
  need(steps.some((s: { enabled?: boolean }) => s?.enabled), '"steps": at least one step must be enabled');
  if (p.length) throw new Error(`config/onboarding.json has problems:\n - ${p.join('\n - ')}`);
  raw.siteUrl = String(raw.siteUrl).replace(/\/+$/, '');
  raw.stripe.card = String(raw.stripe.card).replace(/\s+/g, '');
  return raw as OnboardingConfig;
}

/** {{stamp}} -> yyyymmdd-hhmm of the run. */
export function fillStamp(text: string, now: Date = new Date()): string {
  const z = (n: number): string => String(n).padStart(2, '0');
  return text.replace(/\{\{stamp\}\}/g, `${now.getFullYear()}${z(now.getMonth() + 1)}${z(now.getDate())}-${z(now.getHours())}${z(now.getMinutes())}`);
}

// ────────────────────────────────────────── remembering which sign-up addresses were used
export interface OnboardingState { used: string[]; last?: { email: string; at: string; done?: string[]; org?: string; name?: string } }

export function readState(file: string = STATE_FILE): OnboardingState {
  try { const s = JSON.parse(fs.readFileSync(file, 'utf8')) as OnboardingState; return { used: Array.isArray(s.used) ? s.used : [], last: s.last }; } catch { return { used: [] }; }
}
export function writeState(s: OnboardingState, file: string = STATE_FILE): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(s, null, 2));
}
/** The address for this sign-up: ONBOARD_EMAIL when set, otherwise the first address of the list that was not used yet. */
export function pickEmail(cfg: OnboardingConfig, fromEnv: string | undefined, state: OnboardingState): string {
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  const used = new Set(state.used.map((e) => e.toLowerCase()));
  const free = cfg.emails.find((e) => !used.has(e.toLowerCase()));
  if (!free) throw new Error('Every address in config/onboarding.json "emails" has already been used for a sign-up (see .state/onboarding.json). Add a new address, or set ONBOARD_EMAIL in .env.');
  return free;
}
export function markUsed(email: string, file: string = STATE_FILE, org?: string, name?: string): void {
  const s = readState(file);
  if (!s.used.some((e) => e.toLowerCase() === email.toLowerCase())) s.used.push(email);
  s.last = { email, at: new Date().toISOString(), done: [], ...(org ? { org } : {}), ...(name ? { name } : {}) };
  writeState(s, file);
}
/** Remembers that a step finished for the last account (used to carry on after a failure instead of creating another account). */
export function markDone(key: string, file: string = STATE_FILE): void {
  const s = readState(file);
  if (!s.last) return;
  s.last.done = Array.from(new Set([...(s.last.done ?? []), key]));
  writeState(s, file);
}
/** The last account when the previous run stopped half-way (sign-up done, GitHub not yet) - it is carried on instead of making a new account. */
export function resumable(state: OnboardingState, wanted?: string): { email: string; at: string; done: string[]; org?: string; name?: string } | undefined {
  const l = state.last;
  if (!l || !(l.done ?? []).includes('signup') || (l.done ?? []).includes('github')) return undefined;
  if (wanted && wanted.toLowerCase() !== l.email.toLowerCase()) return undefined;
  return { email: l.email, at: l.at, done: l.done ?? [], org: l.org, name: l.name };
}
