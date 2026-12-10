#!/usr/bin/env node
/**
 * One command that prepares a checkout and packages the app, so no step is ever missed.
 *
 *   1. Ensures electron/text-model-request.js asks a text model for 300 s, not 60 s (notes on a
 *      slow model or a long meeting otherwise fail as "the service did not answer in time").
 *      Idempotent: a file already at 300_000 is left byte-for-byte alone.
 *   2. `npm run fetch:native` — the pinned native engine for this machine into resources/native/.
 *      A no-op once the right version and SKU are there (it reads contract.json and .sku).
 *   3. `npm run build:audio-host` — the per-application capture helper into resources/bin/.
 *      Gitignored, so a fresh clone has none; a missing helper silently falls back to
 *      whole-system capture.
 *   4. `npm run make` — vite build (which also re-bundles electron/*.js into dist-electron/)
 *      then electron-forge make, which copies resources/ into the .app.
 *
 *   node scripts/make-ready.mjs [--no-make] [--timeout <ms>]
 *
 * --no-make stops after the three preparations (useful to check them quickly).
 * --timeout overrides the 300 000 ms the patch writes.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

const args = process.argv.slice(2);
const opt = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const timeoutMs = Number(opt('--timeout') ?? 300_000);
const skipMake = args.includes('--no-make');
/**
 * The local certificate every build is signed with. A stable code identity is what keeps the
 * macOS privacy grants (microphone, System Audio Recording Only) attached across rebuilds: TCC
 * keys a grant to the signature, and an ad-hoc signature's identity is its cdhash, which changes
 * with every build.
 *
 * The identity carries the account's email, so it never lives in git: take it from --sign,
 * then SOKUJI_SIGN_IDENTITY, then the ignored `.signing-identity` file. Without one the build is
 * ad-hoc and macOS asks for the grants again after every rebuild.
 */
function localSignIdentity() {
  const asked = opt('--sign') ?? process.env.SOKUJI_SIGN_IDENTITY;
  if (asked) return asked.trim();
  try {
    const value = fs.readFileSync(path.join(root, '.signing-identity'), 'utf8').trim();
    return value === '' ? null : value;
  } catch {
    return null;
  }
}

const signIdentity = localSignIdentity();

if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
  console.error(`make-ready: --timeout must be a positive number of milliseconds`);
  process.exit(1);
}

const said = (line) => console.log(`[make-ready] ${line}`);

/** Runs one npm script from the repo root, stopping the whole build when it fails. */
function run(script) {
  said(`npm run ${script}`);
  const r = spawnSync('npm', ['run', script], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: signIdentity ? { ...process.env, SOKUJI_SIGN_IDENTITY: signIdentity } : process.env,
  });
  if (r.error) {
    console.error(`[make-ready] ${script} could not start: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`[make-ready] ${script} failed (exit ${r.status ?? 'null'}); stopping.`);
    process.exit(r.status ?? 1);
  }
}

const timeoutFile = path.join(root, 'electron', 'text-model-request.js');

/**
 * The one-line patch, applied only when the constant is not already the wanted number of
 * milliseconds. Matches `60_000`, `60000` and any other literal the file may carry, and writes
 * the digits with a thousands separator the way the file writes them.
 */
function ensureTextModelTimeout() {
  const before = fs.readFileSync(timeoutFile, 'utf8');
  const pattern = /(const REQUEST_TIMEOUT_MS = )(\d[\d_]*)(;)/;
  const match = before.match(pattern);
  if (!match) {
    console.error(`[make-ready] could not find "const REQUEST_TIMEOUT_MS = <digits>;" in ${path.relative(root, timeoutFile)}`);
    process.exit(1);
  }
  const current = Number(match[2].replace(/_/g, ''));
  if (current === timeoutMs) {
    said(`text-model timeout is already ${timeoutMs} ms`);
    return;
  }
  const written = String(timeoutMs).replace(/\B(?=(\d{3})+(?!\d))/g, '_');
  const after = before.replace(pattern, `$1${written}$3`);
  fs.writeFileSync(timeoutFile, after);
  said(`text-model timeout ${current} ms -> ${timeoutMs} ms in electron/text-model-request.js`);
}

said(`repository: ${root}`);
said(signIdentity
  ? `signing identity: ${signIdentity}`
  : 'signing identity: none (.signing-identity missing) — the build is ad-hoc, so macOS will ask for its grants again after it');
ensureTextModelTimeout();
run('fetch:native');
run('build:audio-host');

if (skipMake) {
  said('--no-make: preparations are done; the app was not packaged.');
  process.exit(0);
}

run('make');
said('done: out/ holds the packaged app (and out/make the installer).');
