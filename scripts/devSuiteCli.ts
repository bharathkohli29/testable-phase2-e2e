import * as readline from 'readline';
import * as fs from 'fs';
import * as path from 'path';
import { ROOT } from '../core/paths';
import { loadDevModules, runDevSuite, DevModuleConfig } from '../core/runner/devOrchestrator';

/**
 * CLI + interactive menu for the dev suite (config/modules.dev.json).
 *   --modules a,b,c      run exactly these module keys
 *   --tags a,b,c         same as --modules for now (kept separate for future tag-based filtering)
 *   --preset name        a list from config/devPresets.json (e.g. --preset smoke)
 *   --env DEV|QA         overrides TEST_ENV (default DEV)
 *   --allow-signup       allow the Sign up module (still never creates an account)
 *   --allow-run          allow Lane B to press "Execute run" (also needs ALLOW_EXECUTE_RUN=Y on the Input sheet)
 *   --headed / --headless
 * With none of --modules/--tags/--preset, and a TTY, shows an interactive checklist:
 *   Up/Down or j/k to move, Space to toggle, a = all, n = none, Enter = run, q/Ctrl+C = cancel.
 */

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq !== -1) { out[a.slice(2, eq)] = a.slice(eq + 1); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[key] = next; i++; } else { out[key] = true; }
  }
  return out;
}

function loadPresets(): Record<string, string[]> {
  const file = path.resolve(ROOT, 'config/devPresets.json');
  if (!fs.existsSync(file)) return {};
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete raw._comment;
  return raw;
}

/** Simple arrow/space checklist over the terminal. Resolves with the selected module keys, or undefined if cancelled. */
async function interactiveMenu(modules: DevModuleConfig[]): Promise<string[] | undefined> {
  if (!process.stdin.isTTY) {
    console.log('No --modules/--tags/--preset given and this is not an interactive terminal - running every enabled module.');
    return modules.map((m) => m.key);
  }
  const selected = new Set(modules.map((m) => m.key)); // default: all selected
  let cursor = 0;

  const render = () => {
    console.clear();
    console.log('Dev suite - select modules (Up/Down move, Space toggle, a = all, n = none, Enter = run, q = cancel)\n');
    modules.forEach((m, i) => {
      const box = selected.has(m.key) ? '[x]' : '[ ]';
      const pointer = i === cursor ? '>' : ' ';
      console.log(`${pointer} ${box} ${m.title}  (lane ${m.lane})`);
    });
  };

  return new Promise((resolve) => {
    readline.emitKeypressEvents(process.stdin);
    if (process.stdin.setRawMode) process.stdin.setRawMode(true);
    process.stdin.resume();
    render();

    const onKey = (_str: string, key: readline.Key) => {
      if (key.name === 'up' || key.name === 'k') cursor = (cursor - 1 + modules.length) % modules.length;
      else if (key.name === 'down' || key.name === 'j') cursor = (cursor + 1) % modules.length;
      else if (key.name === 'space') { const k = modules[cursor].key; if (selected.has(k)) selected.delete(k); else selected.add(k); }
      else if (key.sequence === 'a') modules.forEach((m) => selected.add(m.key));
      else if (key.sequence === 'n') selected.clear();
      else if (key.name === 'return') { cleanup(); resolve(Array.from(selected)); return; }
      else if (key.name === 'q' || (key.ctrl && key.name === 'c')) { cleanup(); resolve(undefined); return; }
      render();
    };
    const cleanup = () => {
      process.stdin.removeListener('keypress', onKey);
      if (process.stdin.setRawMode) process.stdin.setRawMode(false);
      process.stdin.pause();
      console.clear();
    };
    process.stdin.on('keypress', onKey);
  });
}

export async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const all = loadDevModules();
  const presets = loadPresets();

  let keys: string[] | undefined;
  if (typeof args.modules === 'string') keys = args.modules.split(',').map((s) => s.trim()).filter(Boolean);
  else if (typeof args.tags === 'string') keys = args.tags.split(',').map((s) => s.trim()).filter(Boolean);
  else if (typeof args.preset === 'string') {
    keys = presets[args.preset];
    if (!keys) { console.error(`Unknown --preset "${args.preset}". Known presets: ${Object.keys(presets).join(', ') || '(none defined)'}`); process.exitCode = 1; return; }
  } else {
    keys = await interactiveMenu(all.filter((m) => m.enabled));
    if (!keys) { console.log('Cancelled - nothing run.'); return; }
  }

  await runDevSuite({
    modules: keys,
    env: typeof args.env === 'string' ? args.env : undefined,
    allowSignup: Boolean(args['allow-signup']),
    allowRun: Boolean(args['allow-run']),
    headless: args.headed ? false : args.headless ? true : undefined,
  });
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exitCode = 1; });
}
