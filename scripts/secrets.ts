/**
 * Credentials in .env are encrypted automatically (see core/secrets.ts).
 *
 *   npm run secrets:encrypt   encrypts every plain credential value in .env now (it also happens at the start of every run)
 *   npm run secrets:watch     keeps running: the moment you SAVE .env with a plain value, it is encrypted (Ctrl+C to stop)
 *   npm run secrets:decrypt   turns every encrypted value in .env back into plain text (on this PC) and switches the automatic encryption off (ENCRYPT_ENV=N)
 *   npm run secrets:check     tells which names in .env can be decrypted on this PC (names only, never values)
 *
 * Type a new value in plain text into .env, save: it turns into dpapi:... (Windows) or enc1:... by itself.
 */
import * as fs from 'fs';
import { DOTENV_FILE, isProtectedName, parseDotEnv, protectDotEnv } from '../core/env';
import * as path from 'path';
import { defaultProtector, isProtected, unprotectAll } from '../core/secrets';

function encryptNow(quiet = false): number {
  try {
    const names = protectDotEnv();
    if (names.length) console.log(`Encrypted in .env (${defaultProtector().name}): ${names.join(', ')}`);
    else if (!quiet) console.log('Nothing to encrypt: every credential in .env is already encrypted (or empty).');
    return 0;
  } catch (e) {
    console.error(`✘ ${(e as Error).message}`);
    return 1;
  }
}


/** Writes the plain values back into .env (a copy of the encrypted file is kept as .env.encrypted-backup). Prints names only, never values. */
function decryptNow(): number {
  if (!fs.existsSync(DOTENV_FILE)) { console.error(`No .env file at ${DOTENV_FILE}.`); return 2; }
  const text = fs.readFileSync(DOTENV_FILE, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const LINE = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/;
  const todo: Array<{ i: number; name: string; head: string; value: string }> = [];
  lines.forEach((l, i) => {
    const m = LINE.exec(l);
    if (!m || !isProtectedName(m[2])) return;
    const v = m[4].trim();
    if (isProtected(v)) todo.push({ i, name: m[2], head: m[1] + m[2] + m[3], value: v });
  });
  let plain: string[] = [];
  if (todo.length) {
    try { plain = unprotectAll(todo.map((t) => t.value)); } catch (e) { console.error(`✘ ${(e as Error).message}\n  Nothing was changed. (Values made on another PC or by another Windows user cannot be decrypted here - type them in plain text instead.)`); return 1; }
    const unsafe = todo.filter((_, n) => plain[n].includes('"') && plain[n].includes("'")).map((t) => t.name);
    if (unsafe.length) { console.error(`✘ ${unsafe.join(', ')} contain both quote characters; type those values in by hand. Nothing was changed.`); return 1; }
    fs.copyFileSync(DOTENV_FILE, path.resolve(path.dirname(DOTENV_FILE), '.env.encrypted-backup'));
    todo.forEach((t, n) => {
      const v = plain[n];
      const q = /[\s#"']/.test(v) ? (v.includes('"') ? `'${v}'` : `"${v}"`) : v;
      lines[t.i] = t.head + q;
    });
  }
  const hasFlag = lines.some((l) => /^\s*ENCRYPT_ENV\s*=/.test(l));
  const out = hasFlag ? lines.map((l) => (/^\s*ENCRYPT_ENV\s*=/.test(l) ? 'ENCRYPT_ENV=N' : l)) : [...lines.filter((l, i) => !(i === lines.length - 1 && l === '')), '', '# Plain credentials: the automatic encryption is off (npm run secrets:encrypt turns the values back into dpapi:...; set ENCRYPT_ENV=Y first)', 'ENCRYPT_ENV=N', ''];
  fs.writeFileSync(DOTENV_FILE, out.join(eol));
  console.log(todo.length ? `Decrypted in .env: ${todo.map((t) => t.name).join(', ')}` : 'No encrypted values in .env.');
  console.log('Automatic encryption is now OFF (ENCRYPT_ENV=N). A copy of the old file is .env.encrypted-backup (still encrypted, only readable on this PC).');
  return 0;
}

function check(): number {
  if (!fs.existsSync(DOTENV_FILE)) { console.error(`No .env file at ${DOTENV_FILE}. Copy .env.example to .env first.`); return 2; }
  const vars = parseDotEnv(fs.readFileSync(DOTENV_FILE, 'utf8'));
  let bad = 0;
  for (const [k, v] of Object.entries(vars)) {
    if (!isProtectedName(k)) continue;
    if (v === '') { console.log(`  - ${k}: empty`); continue; }
    if (!isProtected(v)) { console.log(`  ⚠ ${k}: still plain text (it is encrypted at the next start, or run npm run secrets:encrypt)`); continue; }
    try { unprotectAll([v]); console.log(`  ✔ ${k}: encrypted, can be read on this PC`); } catch { bad++; console.log(`  ✘ ${k}: encrypted, but it CANNOT be read here (made on another PC or by another Windows user) - type it again in plain text`); }
  }
  return bad ? 1 : 0;
}

function watch(): never {
  if (!fs.existsSync(DOTENV_FILE)) { console.error(`No .env file at ${DOTENV_FILE}. Copy .env.example to .env first.`); process.exit(2); }
  console.log(`Watching ${DOTENV_FILE}: plain credentials are encrypted as soon as you save. Ctrl+C to stop.`);
  encryptNow(true);
  let timer: NodeJS.Timeout | undefined;
  fs.watchFile(DOTENV_FILE, { interval: 500 }, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => encryptNow(true), 400);
  });
  return new Promise<never>(() => undefined) as never;
}

const cmd = process.argv[2] || 'encrypt';
if (cmd === 'encrypt') process.exit(encryptNow());
else if (cmd === 'decrypt') process.exit(decryptNow());
else if (cmd === 'check') process.exit(check());
else if (cmd === 'watch') watch();
else { console.error('Use: encrypt | decrypt | check | watch'); process.exit(2); }
