#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Makes the favicon images (src/ui/favicon/favicon-<size>.png) from the app mark of czerner-apps-ui.
// The favicon is the `mark-tile` of the design system (AppMark): the letters on `chrome`, the block
// in the bright signal color of the app. Chromium draws the tile with the real stylesheets and fonts
// of the package at 16, 32 and 180 px. The build (vite.config.ts) puts the images into index.html
// as data: URLs. The result is committed. Run this script again when the mark or the signal color changes.
// CHROMIUM=/path/to/chromium overrides the browser.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const FAVICON_SIZES = [16, 32, 180];
const MARK = 'úk'; // The same letters as the app mark in src/ui/App.tsx.
const TILE = 32; // CSS size of .mark-tile in bundle.css
const OUT = resolve('src/ui/favicon');

// The app color: the same data-signal as the root element of index.html.
const signal = /data-signal="([a-z]+)"/.exec(readFileSync(resolve('index.html'), 'utf8'))?.[1];
if (!signal) throw new Error('index.html has no data-signal attribute');

const css = (name) => pathToFileURL(resolve('node_modules/czerner-apps-ui/css', name)).href;
const tmp = mkdtempSync(join(tmpdir(), 'mytasker-favicon-'));
const page = join(tmp, 'tile.html');
writeFileSync(
  page,
  `<!doctype html><html data-signal="${signal}" data-theme="light"><head><meta charset="utf-8">
<link rel="stylesheet" href="${css('fonts.css')}"><link rel="stylesheet" href="${css('tokens.css')}"><link rel="stylesheet" href="${css('bundle.css')}">
<style>html, body { margin: 0; background: transparent; }</style></head>
<body><span class="mark-tile" id="tile"><span class="mark">${MARK}</span></span></body></html>`,
);

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium' });
try {
  for (const size of FAVICON_SIZES) {
    // The device scale factor draws the 32 px tile at the target size, so the browser renders
    // the glyphs at that size (no scaling of a finished image).
    const ctx = await browser.newContext({ viewport: { width: 64, height: 64 }, deviceScaleFactor: size / TILE });
    const p = await ctx.newPage();
    await p.goto(pathToFileURL(page).href);
    await p.evaluate(() => document.fonts.ready);
    // document.fonts.check() is also true when no face of the family exists. Thus look for a loaded face.
    const ok = await p.evaluate(() =>
      [...document.fonts].some((f) => f.family.replace(/["']/g, '') === 'JetBrains Mono' && f.weight === '700' && f.status === 'loaded'),
    );
    if (!ok) throw new Error('the font JetBrains Mono 700 did not load');
    const file = join(OUT, `favicon-${size}.png`);
    await p.locator('#tile').screenshot({ path: file, omitBackground: true });
    await ctx.close();
    console.log(`wrote ${file}`);
  }
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
