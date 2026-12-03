// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// The Content Security Policy (CSP) of the built file, and the static checks of the build check.
//
// The built index.html has exactly 1 inline <script> and 1 inline <style>. The CSP permits each
// of them by its SHA-256 hash, not with 'unsafe-inline'. Thus the browser blocks a script or a
// style that an attacker injects into the page. vite.config.ts writes the hashes after the
// single-file step. scripts/check-build.mjs checks the result with cspErrors() and urlErrors().
import { createHash } from 'node:crypto';

/** The directives of the CSP. HASHES is replaced with the hashes of the inline blocks. */
export const HASHES = '%HASHES%';
export const CSP_DIRECTIVES = [
  "default-src 'none'",
  `script-src ${HASHES}`,
  `style-src ${HASHES}`,
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  // Trusted Types: the page can use no DOM sink that makes code from a string (innerHTML,
  // script.src, eval), and it cannot create a policy that permits such a sink.
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
];

/** The placeholder in the CSP meta tag between the HTML step and the hash step of the build. */
export const CSP_PLACEHOLDER = '__MYTASKER_CSP__';

/** The inline <script> and <style> blocks of the HTML, with their exact text. */
export function inlineBlocks(html) {
  return [...html.matchAll(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)].map((m) => ({ tag: m[1].toLowerCase(), attrs: m[2], content: m[3] }));
}

/** The CSP source of a text: 'sha256-<base64>'. The browser hashes the UTF-8 text between the tags. */
export const sha256Source = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/** The CSP for the HTML: the directives with the hashes of its inline scripts and styles. */
export function cspFor(html) {
  const blocks = inlineBlocks(html);
  const hashes = (tag) => [...new Set(blocks.filter((b) => b.tag === tag).map((b) => sha256Source(b.content)))].join(' ');
  const scripts = hashes('script');
  const styles = hashes('style');
  if (!scripts || !styles) throw new Error('csp: the HTML must have an inline <script> and an inline <style>');
  return CSP_DIRECTIVES.map((d) => (d.startsWith('script-src') ? d.replace(HASHES, scripts) : d.startsWith('style-src') ? d.replace(HASHES, styles) : d)).join('; ');
}

/** Parses a CSP into a map from the directive name (lower case) to its sources. Errors for a duplicate. */
export function parseCsp(policy) {
  const directives = new Map();
  const errors = [];
  for (const part of policy.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const name = tokens[0].toLowerCase();
    // The browser uses the first directive of a name and ignores the others.
    if (directives.has(name)) errors.push(`CSP has the directive ${name} 2 times`);
    else directives.set(name, tokens.slice(1));
  }
  return { directives, errors };
}

const NONE = ['default-src', 'connect-src', 'worker-src', 'frame-src', 'object-src', 'form-action', 'base-uri'];
const EXACT = { 'img-src': ['blob:', 'data:'], 'font-src': ['data:'], 'require-trusted-types-for': ["'script'"], 'trusted-types': ["'none'"] };
const HASHED = ['script-src', 'style-src'];
const KNOWN = new Set([...NONE, ...Object.keys(EXACT), ...HASHED]);

/** The CSP errors of a built HTML file. An empty list means that the CSP is correct. */
export function cspErrors(html) {
  const metas = [...html.matchAll(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"\s*\/?>/gi)];
  if (metas.length !== 1) return [`expected 1 CSP meta tag, found ${metas.length}`];
  const meta = metas[0];
  const errors = [];
  // A meta CSP applies only to the elements after it.
  const firstBlock = html.search(/<(script|style)\b/i);
  if (firstBlock !== -1 && firstBlock < meta.index) errors.push('the CSP meta tag must come before the first <script> and <style>');
  const { directives, errors: parseErrors } = parseCsp(meta[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  errors.push(...parseErrors);
  for (const name of directives.keys()) if (!KNOWN.has(name)) errors.push(`CSP has an unknown directive ${name}`);
  for (const name of NONE) {
    const s = directives.get(name);
    if (!s || s.length !== 1 || s[0] !== "'none'") errors.push(`CSP must have ${name} 'none', found: ${s ? s.join(' ') : '(missing)'}`);
  }
  for (const [name, want] of Object.entries(EXACT)) {
    const s = directives.get(name);
    if (!s || [...s].sort().join(' ') !== [...want].sort().join(' ')) errors.push(`CSP must have ${name} ${want.join(' ')}, found: ${s ? s.join(' ') : '(missing)'}`);
  }
  const blocks = inlineBlocks(html);
  for (const name of HASHED) {
    const tag = name === 'script-src' ? 'script' : 'style';
    const s = directives.get(name);
    if (!s) {
      errors.push(`CSP lacks ${name}`);
      continue;
    }
    for (const src of s) if (!/^'sha256-[A-Za-z0-9+/]{43}='$/.test(src)) errors.push(`CSP ${name} permits ${src}: only sha256 hashes are permitted`);
    const want = new Set(blocks.filter((b) => b.tag === tag).map((b) => sha256Source(b.content)));
    if (!want.size) errors.push(`the HTML has no inline <${tag}>`);
    for (const h of want) if (!s.includes(h)) errors.push(`CSP ${name} lacks the hash ${h} of an inline <${tag}>`);
    for (const h of s) if (h.startsWith("'sha256-") && !want.has(h)) errors.push(`CSP ${name} has the hash ${h} of no inline <${tag}>`);
  }
  // The count of opening tags must agree with the parsed blocks. Otherwise inlineBlocks() missed a block.
  const opened = (html.match(/<(script|style)\b/gi) ?? []).length;
  if (opened !== blocks.length) errors.push(`found ${opened} <script>/<style> tags but ${blocks.length} complete blocks`);
  for (const b of blocks) if (/\bsrc\s*=/i.test(b.attrs)) errors.push(`external <${b.tag} src> found`);
  return errors;
}

/** The URL hosts that the file can contain: XML namespaces and the reserved test domain. */
const ALLOWED_URLS = [
  { protocol: 'http:', hostname: 'www.w3.org' },
  { protocol: 'https:', hostname: 'example.invalid' },
];
/**
 * Exact URLs that the file can contain: the 2 URLs in the unchanged text of the SIL Open Font
 * License of the fonts (THIRD-PARTY-NOTICES.md, shown as text in the license dialog). Text is not a
 * request: the browser step of the build check makes sure that the page makes no request.
 */
const ALLOWED_EXACT = new Set(['http://scripts.sil.org/OFL', 'https://github.com/JetBrains/JetBrainsMono']);

/** The external URLs (http, https, ws, wss) of the HTML that are not in the allow list. */
export function urlErrors(html) {
  const urls = [...html.matchAll(/\b(?:https?|wss?):\/\/[^\s"'`)<>\\]+/gi)].map((m) => m[0]);
  const bad = urls.filter((u) => {
    if (ALLOWED_EXACT.has(u)) return false;
    let url;
    try {
      url = new URL(u);
    } catch {
      return true;
    }
    // Compare the parsed host exactly. A prefix match permits https://example.invalid.attacker.test.
    return !ALLOWED_URLS.some((a) => a.protocol === url.protocol && a.hostname === url.hostname && url.port === '' && url.username === '' && url.password === '');
  });
  return [...new Set(bad)];
}
