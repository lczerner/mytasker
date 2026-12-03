// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gitCommit } from './scripts/commit.mjs';
import { CSP_PLACEHOLDER, cspFor } from './scripts/csp.mjs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));


// Strict CSP for the built file (scripts/csp.mjs). No network: connect-src 'none', no remote sources.
// The CSP permits the inline script and the inline style only by their SHA-256 hashes.
// Step 1 (HTML): put the CSP meta tag with a placeholder at the top of <head>.
// Step 2 (after the single-file step): replace the placeholder with the CSP and the hashes of the
// final inline <script> and <style>. The plugin must come after viteSingleFile() in the list.
function csp(): Plugin {
  return {
    name: 'inject-csp',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml(html) {
      return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP_PLACEHOLDER}" />`);
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const asset = bundle['index.html'];
        if (!asset || asset.type !== 'asset' || typeof asset.source !== 'string') throw new Error('inject-csp: index.html not found');
        if (asset.source.split(CSP_PLACEHOLDER).length !== 2) throw new Error('inject-csp: expected exactly 1 CSP placeholder');
        asset.source = asset.source.replace(CSP_PLACEHOLDER, () => cspFor(asset.source as string));
      },
    },
  };
}

// The favicon: the mark tile of the design system (AppMark), drawn by scripts/favicon.mjs.
// The images are data: URLs in the file, so the browser makes no request (CSP img-src data:).
const FAVICON_SIZES = [16, 32, 180];

function favicon(): Plugin {
  return {
    name: 'inject-favicon',
    transformIndexHtml(html) {
      const links = FAVICON_SIZES.map((size) => {
        const data = readFileSync(resolve('src/ui/favicon', `favicon-${size}.png`)).toString('base64');
        const rel = size === 180 ? 'apple-touch-icon' : 'icon';
        return `<link rel="${rel}" type="image/png" sizes="${size}x${size}" href="data:image/png;base64,${data}" />`;
      });
      return html.replace('</title>', `</title>\n    ${links.join('\n    ')}`);
    },
  };
}

export default defineConfig({
  plugins: [preact({ prerender: { enabled: false } }), viteSingleFile({ removeViteModuleLoader: true }), csp(), favicon()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version), __APP_COMMIT__: JSON.stringify(gitCommit()) },
  build: { target: 'es2022', assetsInlineLimit: 100_000_000, cssCodeSplit: false, modulePreload: false, outDir: 'dist', emptyOutDir: true },
});
