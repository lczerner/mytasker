#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Software bill of materials (SBOM) of the installed packages (`npm ci` first, also in
// ../oplog-core and ../czerner-apps-ui), with the npm built-in `npm sbom`.
//
//   release/sbom/runtime.<ext>.json  packages that ship in app/index.html (no dev dependencies)
//   release/sbom/build.<ext>.json    all packages, including the build and test toolchain
//
// Usage: node scripts/sbom.mjs [cyclonedx|spdx] [--skip-other-oplog-core]   (default: cyclonedx)
//
// Checks (exit 1 on a failure):
//  - each runtime dependency of package.json is in the runtime SBOM,
//  - each runtime dependency has a section "## <name> <version>" in THIRD-PARTY-NOTICES.md,
//  - each third-party work inside a linked package (third-party.json of czerner-apps-ui: the fonts)
//    has a section "## <name> <version>" in THIRD-PARTY-NOTICES.md.
//
// The runtime SBOM comes from the full CycloneDX SBOM: each dev package has the property
// cdx:npm:package:development=true, and all packages without it are runtime packages.
// oplog-core and czerner-apps-ui are local links (file:../<name>, scripts/linked-ref.mjs): the SBOM
// lists each with the version of its package.json. The exact commits are in .oplog-core-ref and
// .czerner-apps-ui-ref and in the metadata of the SBOM. `npm sbom` refuses a link to a different
// folder (OPLOG_CORE_DIR, CZERNER_APPS_UI_DIR). Thus this script stops if a link in node_modules
// does not point to ../<name>. With --skip-other-oplog-core ("make check"), it writes a warning
// and exits with 0 in this case.
// The third-party works inside a linked package (the fonts of czerner-apps-ui) are not npm
// packages. The script adds them to both SBOMs as components that the linked package contains.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGES, pinnedCommit } from './linked-ref.mjs';

const args = process.argv.slice(2);
const skipOther = args.includes('--skip-other-oplog-core');
const positional = args.filter((a) => a !== '--skip-other-oplog-core');
const format = positional[0] ?? 'cyclonedx';
if (!['cyclonedx', 'spdx'].includes(format) || positional.length > 1) {
  console.error('usage: sbom.mjs [cyclonedx|spdx] [--skip-other-oplog-core]');
  process.exit(2);
}
const fail = (m) => {
  console.error(`SBOM check failed: ${m}`);
  process.exit(1);
};
for (const [name, p] of Object.entries(PACKAGES)) {
  let linked = null;
  try {
    linked = realpathSync(`node_modules/${name}`);
  } catch {}
  if (linked === null) fail(`node_modules/${name} is missing: run npm ci`);
  if (!existsSync(`../${name}`) || linked !== realpathSync(`../${name}`)) {
    if (skipOther) {
      console.log(`WARNING: no SBOM checks: node_modules/${name} links to ${linked}, not to ../${name} (${p.env}). npm sbom accepts only the folder of package.json. The CI runs the SBOM checks.`);
      process.exit(0);
    }
    fail(`node_modules/${name} links to ${linked}, not to ../${name} (package.json). npm sbom accepts only the folder of package.json. Run unset ${p.env}, then make ${name}-link`);
  }
}
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
// Not --package-lock-only: the linked oplog-core declares dev dependencies that are not in this
// lock file, and npm then refuses the lock file alone (ESBOMPROBLEMS).
const sbom = (fmt) => JSON.parse(execFileSync(npm, ['sbom', '--sbom-format', fmt], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
const isDev = (c) => (c.properties ?? []).some((p) => p.name === 'cdx:npm:package:development' && p.value === 'true');

const cdx = sbom('cyclonedx');
const runtimeComps = cdx.components.filter((c) => !isDev(c));
const runtimeRefs = new Set(runtimeComps.map((c) => c['bom-ref']));
const runtimeIds = new Set(runtimeComps.map((c) => `${c.name}@${c.version}`));

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const notices = readFileSync('THIRD-PARTY-NOTICES.md', 'utf8');
for (const d of Object.keys(pkg.dependencies ?? {})) {
  const id = [...runtimeIds].find((x) => x.startsWith(`${d}@`));
  if (!id) fail(`runtime dependency ${d} is missing in the runtime SBOM`);
  const version = id.slice(d.length + 1);
  if (!notices.includes(`## ${d} ${version}\n`)) fail(`THIRD-PARTY-NOTICES.md lacks the section "## ${d} ${version}"`);
}

// The commits of the linked packages that this version uses (CI checks out exactly these commits).
const refs = Object.keys(PACKAGES)
  .map((name) => ({ name, commit: pinnedCommit(name) }))
  .filter((r) => r.commit !== null);

// The third-party works inside the linked packages (third-party.json), with the package that contains them.
const works = Object.keys(PACKAGES).flatMap((name) => {
  const list = join('node_modules', name, 'third-party.json');
  return existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')).components.map((c) => ({ ...c, parent: name })) : [];
});
const workId = (w) => `${w.parent}-${w.name}`.toLowerCase().replace(/[^a-z0-9.-]+/g, '-');
for (const w of works) if (!notices.includes(`## ${w.name} ${w.version}\n`)) fail(`THIRD-PARTY-NOTICES.md lacks the section "## ${w.name} ${w.version}" (inside ${w.parent})`);

let full;
let runtime;
let ext;
if (format === 'cyclonedx') {
  ext = 'cdx';
  const props = refs.map((r) => ({ name: `mytasker:${r.name}:commit`, value: r.commit }));
  // The works as components of type "file", and a "dependsOn" from the package that contains them.
  const workComponents = works.map((w) => ({
    type: 'file',
    'bom-ref': `work:${workId(w)}`,
    name: w.name,
    version: w.version,
    licenses: [{ license: { id: w.license } }],
    properties: [
      { name: 'mytasker:source', value: w.source },
      { name: 'mytasker:files', value: `${w.parent}/${w.files}` },
    ],
  }));
  const parentRef = (name) => cdx.components.find((c) => c.name === name)?.['bom-ref'];
  for (const w of works) if (!parentRef(w.parent)) fail(`${w.parent} (the package that contains ${w.name}) is missing in the SBOM`);
  const deps = (cdx.dependencies ?? []).map((d) => {
    const inside = works.filter((w) => parentRef(w.parent) === d.ref).map((w) => `work:${workId(w)}`);
    return inside.length ? { ...d, dependsOn: [...(d.dependsOn ?? []), ...inside] } : d;
  });
  for (const w of works) {
    const ref = parentRef(w.parent);
    if (!deps.some((d) => d.ref === ref)) deps.push({ ref, dependsOn: [`work:${workId(w)}`] });
  }
  deps.push(...workComponents.map((c) => ({ ref: c['bom-ref'], dependsOn: [] })));
  full = { ...cdx, components: [...cdx.components, ...workComponents], dependencies: deps, metadata: { ...cdx.metadata, properties: [...(cdx.metadata.properties ?? []), ...props] } };
  const root = cdx.metadata.component['bom-ref'];
  const keep = new Set([...runtimeRefs, ...workComponents.map((c) => c['bom-ref'])]);
  runtime = {
    ...full,
    // Each document has its own identifier (CycloneDX serialNumber).
    serialNumber: `urn:uuid:${randomUUID()}`,
    components: full.components.filter((c) => keep.has(c['bom-ref'])),
    dependencies: full.dependencies
      .filter((d) => d.ref === root || keep.has(d.ref))
      .map((d) => ({ ...d, dependsOn: (d.dependsOn ?? []).filter((r) => keep.has(r)) })),
  };
} else {
  ext = 'spdx';
  full = sbom('spdx');
  if (refs.length) full.comment = refs.map((r) => `${r.name} commit ${r.commit}`).join('; ');
  // The works as packages, and a CONTAINS relationship from the package that contains them.
  for (const w of works) {
    const parent = full.packages.find((p) => p.name === w.parent);
    if (!parent) fail(`${w.parent} (the package that contains ${w.name}) is missing in the SBOM`);
    const id = `SPDXRef-work-${workId(w)}`;
    full.packages.push({ name: w.name, SPDXID: id, versionInfo: w.version, downloadLocation: 'NOASSERTION', filesAnalyzed: false, licenseConcluded: w.license, licenseDeclared: w.license, copyrightText: 'NOASSERTION', comment: `${w.parent}/${w.files}, from ${w.source}` });
    full.relationships = [...(full.relationships ?? []), { spdxElementId: parent.SPDXID, relationshipType: 'CONTAINS', relatedSpdxElement: id }];
    runtimeIds.add(`${w.name}@${w.version}`);
  }
  const rootIds = rootIdsOf(full);
  const keep = new Set(full.packages.filter((p) => rootIds.has(p.SPDXID) || runtimeIds.has(`${p.name}@${p.versionInfo}`)).map((p) => p.SPDXID));
  keep.add(full.SPDXID);
  runtime = {
    ...full,
    name: `${full.name} (runtime)`,
    // Each document has its own identifier (SPDX documentNamespace).
    documentNamespace: `${full.documentNamespace}-runtime`,
    packages: full.packages.filter((p) => keep.has(p.SPDXID)),
    relationships: (full.relationships ?? []).filter((r) => keep.has(r.spdxElementId) && keep.has(r.relatedSpdxElement)),
  };
}

mkdirSync('release/sbom', { recursive: true });
for (const [name, doc] of [['runtime', runtime], ['build', full]]) {
  const path = `release/sbom/${name}.${ext}.json`;
  writeFileSync(path, JSON.stringify(doc, null, 2) + '\n');
  const list = format === 'cyclonedx' ? doc.components.map((c) => `${c.name}@${c.version}`) : doc.packages.filter((p) => !rootIdsOf(doc).has(p.SPDXID)).map((p) => `${p.name}@${p.versionInfo}`);
  console.log(`${path}: ${list.length} packages${name === 'runtime' ? ` (${list.join(', ')})` : ''}`);
}

function rootIdsOf(doc) {
  return new Set((doc.relationships ?? []).filter((r) => r.relationshipType === 'DESCRIBES').map((r) => r.relatedSpdxElement));
}
