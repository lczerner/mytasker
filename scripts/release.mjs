#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Builds the release package in release/app/: index.html, LICENSE, THIRD-PARTY-NOTICES.md, VERSION, SHA256SUMS,
// the full installation release/mytasker-<version>.zip (the folder skeleton with these files in app/),
// and the SBOMs in release/sbom/ (runtime + build, CycloneDX).
// Copy the CONTENT of release/app/ into <SharedRoot>/app/ (admins only), or extract the archive.
//
// A release must be reproducible from the tag. Thus the script stops if the git tree is not
// clean (a changed tracked file, or an untracked file that git does not ignore), or if HEAD is
// not exactly the commit of the tag v<version of package.json>. At the end, it prints the
// SHA-256 of the archive. The maintainer publishes this value on the release page.
//
// RELEASE_UNTAGGED=1 permits a dirty tree or an untagged HEAD, for local tests only (make
// test-folder). Such a package is not a release: VERSION says so, and the archive name ends
// with "-test".
import { createHash } from 'node:crypto';
import { execFileSync, execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitCommit } from './commit.mjs';
import { zip } from './zip.mjs';
import { PACKAGES } from './linked-ref.mjs';

// A release uses only ../oplog-core and ../czerner-apps-ui, the folders of package.json: npm sbom
// refuses a link to a different folder (OPLOG_CORE_DIR, CZERNER_APPS_UI_DIR). Stop here, before the
// build, and not later in sbom.mjs.
const real = (p) => (existsSync(p) ? realpathSync(p) : null);
for (const [name, p] of Object.entries(PACKAGES)) {
  const linked = real(`node_modules/${name}`);
  if (linked === null || linked !== real(`../${name}`) || real(process.env[p.env] || `../${name}`) !== linked) {
    console.error(`release: a release uses only ../${name}. Run unset ${p.env}, then make ${name}-link.`);
    process.exit(1);
  }
}
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tag = `v${pkg.version}`;
const problems = [];
// Untracked files that git does not ignore count: the build can read them (for example src/x.js).
const status = git('status', '--porcelain', '--untracked-files=all');
if (status) problems.push(`the git tree is not clean:\n${status.split('\n').slice(0, 10).join('\n')}`);
let tagCommit = '';
try {
  tagCommit = git('rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`);
} catch {
  // No such tag.
}
const head = git('rev-parse', 'HEAD');
if (!tagCommit) problems.push(`the tag ${tag} does not exist`);
else if (tagCommit !== head) problems.push(`HEAD (${head.slice(0, 12)}) is not the commit of the tag ${tag} (${tagCommit.slice(0, 12)})`);
const test = problems.length > 0;
if (test && process.env.RELEASE_UNTAGGED !== '1') {
  console.error(`release: refused. A release must be built from a clean tree at the tag ${tag}.`);
  for (const p of problems) console.error(`  - ${p}`);
  console.error('For a local test package only, set RELEASE_UNTAGGED=1 (make test-folder does this).');
  process.exit(1);
}
if (test) console.warn(`release: RELEASE_UNTAGGED=1: a TEST package, NOT A RELEASE:\n  - ${problems.join('\n  - ')}`);
// The release and its SBOM must use exactly the pinned code of the linked packages
// (.oplog-core-ref, .czerner-apps-ui-ref).
for (const name of Object.keys(PACKAGES)) execSync(`node scripts/linked-ref.mjs ${name} check`, { stdio: 'inherit' });
execSync('npm run build', { stdio: 'inherit' });
// The SBOMs of this release (release/sbom/), with their checks (runtime packages and notices).
execSync('node scripts/sbom.mjs cyclonedx', { stdio: 'inherit' });
// The same helper as the build: VERSION and the information bar show the same commit.
const commit = gitCommit();
// The checks above ran before the build. The build must not change the tree.
if (!test && commit.endsWith('-dirty')) {
  console.error(`release: refused. The tree changed during the build (${commit}).`);
  process.exit(1);
}
mkdirSync('release/app', { recursive: true });
const files = ['index.html', 'LICENSE', 'THIRD-PARTY-NOTICES.md'];
copyFileSync('dist/index.html', 'release/app/index.html');
copyFileSync('LICENSE', 'release/app/LICENSE');
copyFileSync('THIRD-PARTY-NOTICES.md', 'release/app/THIRD-PARTY-NOTICES.md');
writeFileSync('release/app/VERSION', `${pkg.version} (${commit})${test ? ' TEST BUILD, NOT A RELEASE' : ''}\n`);
// SHA256SUMS covers VERSION too. It does not cover itself.
const sums = [...files, 'VERSION'].map((f) => `${createHash('sha256').update(readFileSync(`release/app/${f}`)).digest('hex')}  ${f}`);
writeFileSync('release/app/SHA256SUMS', sums.join('\n') + '\n');
console.log(`release/app: version ${pkg.version} (${commit}), sha256 ${sums[0].split(' ')[0]}`);

// The full installation: the folder skeleton of create-folders.sh, with the release files in app/.
// Only the listed files: release/app/ is not emptied, and an old or stray file (for example a
// trust-root.json of a local test) must not go into the archive.
const ROOT = 'Ukoly';
const tmp = mkdtempSync(join(tmpdir(), 'mytasker-release-'));
try {
  execFileSync('sh', ['release/create-folders.sh', join(tmp, ROOT)], { stdio: 'ignore' });
  for (const f of [...files, 'VERSION', 'SHA256SUMS']) copyFileSync(`release/app/${f}`, join(tmp, ROOT, 'app', f));
  const entries = [];
  const walk = (rel) => {
    entries.push({ name: `${rel}/` });
    for (const e of readdirSync(join(tmp, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isDirectory()) walk(`${rel}/${e.name}`);
      else entries.push({ name: `${rel}/${e.name}`, data: readFileSync(join(tmp, rel, e.name)) });
    }
  };
  walk(ROOT);
  const archive = `release/mytasker-${pkg.version}${test ? '-test' : ''}.zip`;
  const data = zip(entries);
  writeFileSync(archive, data);
  console.log(`${archive}: ${entries.length} entries, folder ${ROOT}/`);
  // Publish this value on the release page. The admin compares it with the downloaded archive.
  console.log(`SHA-256 of the archive: ${createHash('sha256').update(data).digest('hex')}  ${archive.slice('release/'.length)}`);
  if (test) console.warn('This package is a TEST package, NOT A RELEASE. Do not distribute it.');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
