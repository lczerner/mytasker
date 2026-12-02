// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// The CSP of the built page must block all network access (AGENTS.md §2) and permit only the
// inline script and style of the build, by their hashes. The static checks of the build check
// (scripts/csp.mjs) must refuse a weak CSP, a wrong hash and an external URL.
import { CSP_DIRECTIVES, CSP_PLACEHOLDER, cspErrors, cspFor, parseCsp, sha256Source, urlErrors } from '../../scripts/csp.mjs';

const directives = parseCsp(CSP_DIRECTIVES.join('; ')).directives;

/** A synthetic built page with the CSP of the build. */
function page(script = 'console.log(1)', style = 'body{color:red}', csp?: string): string {
  const html = `<!doctype html><html><head><meta charset="UTF-8" />\n<meta http-equiv="Content-Security-Policy" content="${CSP_PLACEHOLDER}" />\n<script type="module" crossorigin>${script}</script>\n<style rel="stylesheet" crossorigin>${style}</style></head><body></body></html>`;
  return html.replace(CSP_PLACEHOLDER, csp ?? cspFor(html));
}
const withPolicy = (f: (csp: string) => string) => {
  const good = page();
  const csp = /content="([^"]+)"/.exec(good.split('\n')[1])![1];
  return good.replace(csp, f(csp));
};

describe('CSP', () => {
  it('blocks network access and remote sources', () => {
    for (const d of ['default-src', 'connect-src', 'form-action', 'base-uri', 'frame-src', 'object-src', 'worker-src']) expect(directives.get(d)).toEqual(["'none'"]);
  });

  it('permits only hashed inline code, local image sources and no Trusted Types policy', () => {
    expect(directives.get('img-src')).toEqual(['data:', 'blob:']);
    expect(directives.get('require-trusted-types-for')).toEqual(["'script'"]);
    expect(directives.get('trusted-types')).toEqual(["'none'"]);
    const csp = parseCsp(cspFor(page())).directives;
    expect(csp.get('script-src')).toEqual([sha256Source('console.log(1)')]);
    expect(csp.get('style-src')).toEqual([sha256Source('body{color:red}')]);
    for (const [, sources] of csp) for (const s of sources) expect(s).not.toMatch(/^(https?:|wss?:|\*|'unsafe-)/);
  });

  it('computes the hash as the browser does (SHA-256 of the UTF-8 text, base64)', () => {
    expect(sha256Source('')).toBe("'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='");
    expect(sha256Source('ž')).not.toBe(sha256Source('z'));
  });
});

describe('build check of the CSP (cspErrors)', () => {
  it('accepts the CSP of the build', () => {
    expect(cspErrors(page())).toEqual([]);
  });

  it("refuses 'unsafe-inline' or 'unsafe-eval' in script-src", () => {
    expect(cspErrors(withPolicy((c) => c.replace('script-src ', "script-src 'unsafe-inline' ")))).toContainEqual(expect.stringContaining("permits 'unsafe-inline'"));
    expect(cspErrors(withPolicy((c) => c.replace('script-src ', "script-src 'unsafe-eval' ")))).toContainEqual(expect.stringContaining("permits 'unsafe-eval'"));
    expect(cspErrors(withPolicy((c) => c.replace('style-src ', "style-src 'unsafe-inline' ")))).toContainEqual(expect.stringContaining("permits 'unsafe-inline'"));
  });

  it('refuses a wrong or a missing hash', () => {
    const changed = page().replace('console.log(1)', 'console.log(2)');
    expect(cspErrors(changed)).toContainEqual(expect.stringContaining('lacks the hash'));
    expect(cspErrors(changed)).toContainEqual(expect.stringContaining('of no inline <script>'));
    expect(cspErrors(page().replace('</head>', '<script>alert(1)</script></head>'))).toContainEqual(expect.stringContaining('lacks the hash'));
  });

  it('refuses a weak or a missing directive', () => {
    expect(cspErrors(withPolicy((c) => c.replace("connect-src 'none'", 'connect-src *')))).toContainEqual(expect.stringContaining('connect-src'));
    expect(cspErrors(withPolicy((c) => c.replace("default-src 'none'; ", '')))).toContainEqual(expect.stringContaining('default-src'));
    expect(cspErrors(withPolicy((c) => c.replace("base-uri 'none'", 'base-uri https:')))).toContainEqual(expect.stringContaining('base-uri'));
    expect(cspErrors(withPolicy((c) => c.replace("object-src 'none'", "object-src 'self'")))).toContainEqual(expect.stringContaining('object-src'));
    expect(cspErrors(withPolicy((c) => c.replace("form-action 'none'", "form-action 'self'")))).toContainEqual(expect.stringContaining('form-action'));
    expect(cspErrors(withPolicy((c) => c.replace('img-src data: blob:', 'img-src data: blob: https:')))).toContainEqual(expect.stringContaining('img-src'));
    expect(cspErrors(withPolicy((c) => `${c}; script-src-elem 'unsafe-inline'`))).toContainEqual(expect.stringContaining('unknown directive script-src-elem'));
    expect(cspErrors(withPolicy((c) => `${c}; connect-src *`))).toContainEqual(expect.stringContaining('2 times'));
  });

  it('refuses a page without the CSP or with the CSP after a script', () => {
    expect(cspErrors(page().replace(/<meta http-equiv[^>]*>/, ''))).toEqual(['expected 1 CSP meta tag, found 0']);
    const late = page().replace('<script', '<script>1</script><script');
    expect(cspErrors(late)).toContainEqual(expect.stringContaining('lacks the hash'));
    const moved = page().replace(/(<meta http-equiv[^>]*>)\n(<script[\s\S]*?<\/script>)/, '$2\n$1');
    expect(cspErrors(moved)).toContainEqual(expect.stringContaining('must come before'));
  });
});

describe('build check of URLs (urlErrors)', () => {
  it('permits only the exact allowed hosts', () => {
    expect(urlErrors('x http://www.w3.org/2000/svg https://example.invalid/a https://example.invalid')).toEqual([]);
    expect(urlErrors('https://example.invalid.attacker.test/x')).toEqual(['https://example.invalid.attacker.test/x']);
    expect(urlErrors('https://example.invalid@attacker.test/')).toEqual(['https://example.invalid@attacker.test/']);
    expect(urlErrors('https://example.invalid:8443/')).toEqual(['https://example.invalid:8443/']);
    expect(urlErrors('http://www.w3.org.attacker.test/')).toEqual(['http://www.w3.org.attacker.test/']);
    expect(urlErrors('https://www.w3.org/ wss://example.invalid/')).toEqual(['https://www.w3.org/', 'wss://example.invalid/']);
  });

  it('permits the 2 URLs of the font license text only exactly', () => {
    expect(urlErrors('see http://scripts.sil.org/OFL and https://github.com/JetBrains/JetBrainsMono')).toEqual([]);
    expect(urlErrors('https://scripts.sil.org/OFL http://scripts.sil.org/OFL/x https://github.com/JetBrains/JetBrainsMono/x https://github.com/x')).toEqual([
      'https://scripts.sil.org/OFL',
      'http://scripts.sil.org/OFL/x',
      'https://github.com/JetBrains/JetBrainsMono/x',
      'https://github.com/x',
    ]);
  });
});
