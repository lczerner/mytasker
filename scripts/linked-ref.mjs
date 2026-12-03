#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// The linked packages: separate repositories of the same author next to mytasker, linked as
// "file:../<name>" (AGENTS.md §7.1). Each has a ref file with the commit that this version of
// mytasker uses. The CI checks out exactly this commit of the public repository.
//
//   node scripts/linked-ref.mjs <name> check    compare the folder of the package with its ref file
//   node scripts/linked-ref.mjs <name> update   write the HEAD of the folder to the ref file
//   node scripts/linked-ref.mjs <name> link     link node_modules/<name> to the folder
//
// <name> is a key of PACKAGES: oplog-core (the op-log core) or czerner-apps-ui (the design
// language). The folder is the value of the environment variable of the package, relative to the
// root of mytasker. The default is ../<name>, the folder of package.json and of the CI. Use another
// folder for local work only, for example a git worktree. "npm install" and "npm ci" link
// node_modules/<name> to ../<name> again. Then run "link" again.
//
// "check" exits with 1 if the CODE of the folder (the paths in `code`) differs from the pinned
// commit, or has uncommitted changes: then the local tests do not test the code that the CI tests.
// Commits with only docs or CI files are permitted. "check" also exits with 1 if node_modules/<name>
// is not a link to the folder: then the build and the tests do not use the folder that "check" checks.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGES = {
  'oplog-core': { env: 'OPLOG_CORE_DIR', ref: '.oplog-core-ref', code: ['src', 'package.json', 'package-lock.json', 'tsconfig.json'] },
  'czerner-apps-ui': { env: 'CZERNER_APPS_UI_DIR', ref: '.czerner-apps-ui-ref', code: ['css', 'fonts', 'src', 'tokens', 'third-party.json', 'package.json', 'package-lock.json'] },
};

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The pinned commit of a linked package, or null if its ref file is missing. */
export function pinnedCommit(pkg) {
  const file = join(root, PACKAGES[pkg].ref);
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : null;
}

function main(pkg, mode) {
  const p = PACKAGES[pkg];
  const REF = join(root, p.ref);
  const LINK = join(root, 'node_modules', pkg);
  const setting = process.env[p.env] || `../${pkg}`;
  const dir = resolve(root, setting);
  const name = setting === `../${pkg}` ? `../${pkg}` : `${setting} (${p.env})`;
  const die = (m) => {
    console.error(`${pkg}: ${m}`);
    process.exit(1);
  };
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  let head;
  let top;
  try {
    head = git('rev-parse', 'HEAD');
    top = git('rev-parse', '--show-toplevel');
  } catch {
    die(`${name} is missing or is not a git repository with a work tree (README, "Quick start")`);
  }
  if (realpathSync(top) !== realpathSync(dir)) die(`${name} is not the top folder of a git repository`);
  let pkgName = null;
  try {
    pkgName = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name;
  } catch {}
  if (pkgName !== pkg) die(`${name} is not the ${pkg} repository (package.json: "name" must be "${pkg}")`);

  if (mode === 'link') {
    if (!existsSync(join(root, 'node_modules'))) die('node_modules is missing: run npm ci first');
    let old = null;
    try {
      old = lstatSync(LINK);
    } catch {}
    if (old && !old.isSymbolicLink()) die(`${relative(root, LINK)} is not a link: remove it first`);
    if (old) rmSync(LINK);
    symlinkSync(dir, LINK, 'dir');
    console.log(`${relative(root, LINK)} -> ${dir}`);
    return;
  }

  const dirty = git('status', '--porcelain', '--', ...p.code) !== '';
  if (mode === 'update') {
    if (dirty) die(`${name} has uncommitted changes: commit them first.`);
    writeFileSync(REF, head + '\n');
    console.log(`${p.ref}: ${head} (from ${name})`);
    return;
  }

  // mode === 'check'
  const ref = pinnedCommit(pkg);
  if (ref === null) die(`${p.ref} is missing (make ${pkg}-ref)`);
  if (!/^[0-9a-f]{40}$/.test(ref)) die(`${p.ref} must contain a full 40-character commit SHA (make ${pkg}-ref)`);
  const problems = [];
  let used = null;
  try {
    used = realpathSync(LINK);
  } catch {}
  if (used === null) problems.push(`${relative(root, LINK)} is missing: run npm ci`);
  else if (used !== realpathSync(dir)) {
    problems.push(`the build uses ${used} (node_modules/${pkg}), not ${name}. Run make ${pkg}-link, or set ${p.env} to the folder that the build uses`);
  }
  if (dirty) problems.push(`${name} has uncommitted changes in its code`);
  if (ref !== head) {
    let changed = '';
    try {
      changed = git('diff', '--name-only', ref, 'HEAD', '--', ...p.code);
    } catch {
      changed = `(the pinned commit is not in ${name}: git fetch there)`;
    }
    if (changed) problems.push(`the code of ${name} (HEAD ${head.slice(0, 12)}) differs from ${p.ref} ${ref.slice(0, 12)}: ${changed.split('\n').join(', ')}. Commit and push ${pkg}, then run make ${pkg}-ref`);
  }
  if (problems.length) die(problems.join('; '));
  console.log(`ok: ${pkg} at ${ref.slice(0, 12)} (${p.ref}) in ${name}`);
}

// Run as a script, not imported (sbom.mjs and release.mjs import it). Not the property "main" of
// import.meta: Node 22 before 22.18 does not have it, and a check must never pass silently.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [pkg, mode = 'check'] = process.argv.slice(2);
  if (!Object.hasOwn(PACKAGES, pkg ?? '') || !['check', 'update', 'link'].includes(mode)) {
    console.error(`usage: linked-ref.mjs <name> check|update|link  (name: ${Object.keys(PACKAGES).join(', ')})`);
    process.exit(2);
  }
  main(pkg, mode);
}
