/**
 * Entrypoint for the dev-site suite. This file MUST set INPUT_FILE / TEST_ENV before any core/* module is
 * imported anywhere in the process (core/paths.ts resolves INPUT_FILE once, at import time) - so it uses
 * require() here instead of import, and only hands off to devSuiteCli.ts (which uses normal imports) once
 * the env vars are already set.
 */
process.env.INPUT_FILE = process.env.INPUT_FILE || 'input/testable-dev-input.xlsx';
process.env.TEST_ENV = process.env.TEST_ENV || 'DEV';

// eslint-disable-next-line @typescript-eslint/no-var-requires
require('./devSuiteCli').main();
