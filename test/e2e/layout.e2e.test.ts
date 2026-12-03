// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Layout test: no page scrolls sideways, and no content leaks out of its box,
// at 1000, 1400 and 1920 px, with normal and with wider fonts. Data: ?demo=large (synthetic).
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';

const DIST = resolve('dist/index.html');
let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium' });
});
afterAll(async () => browser?.close());

const PAGES = ['#/all', '#/all?view=table', '#/mine?view=table', '#/admin/users', '#/admin/tags', '#/admin/audit', '#/admin/integrity', '#/admin/settings', '#/help', '#/help/admin'];

/** Elements whose content is wider than the element, and that do not clip or scroll on purpose. */
async function leaks(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const doc = document.scrollingElement!;
    if (doc.scrollWidth > window.innerWidth + 1) out.push(`page scrolls sideways: ${doc.scrollWidth} > ${window.innerWidth}`);
    for (const el of document.querySelectorAll<HTMLElement>('.task, .drawer, .page, td, th, .column, .side a, .top, .task-head, .sec, .enroll, .filter-chips, .filter-row')) {
      const cs = getComputedStyle(el);
      if (/(auto|scroll|hidden)/.test(cs.overflowX)) continue;
      if (el.scrollWidth > el.clientWidth + 2) out.push(`${el.className || el.tagName}: ${el.scrollWidth} > ${el.clientWidth} (${(el.textContent ?? '').slice(0, 40)})`);
    }
    return out;
  });
}

describe('layout', () => {
  for (const width of [1000, 1400, 1920])
    for (const wide of [false, true])
      it(`${width} px, ${wide ? 'wider' : 'normal'} fonts`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        await page.goto(`file://${DIST}?demo=large#/all`);
        await page.waitForSelector('.board', { timeout: 60_000 });
        // The CSP blocks a new <style> (page.addStyleTag). The CSSOM is not blocked, and the CSP stays active.
        if (wide)
          await page.evaluate(() => {
            const sheet = document.styleSheets[0];
            sheet.insertRule('* { letter-spacing: 0.06em !important; }', sheet.cssRules.length);
          });
        const found: string[] = [];
        for (const h of PAGES) {
          await page.evaluate((x) => (location.hash = x), h);
          await page.waitForFunction((x) => document.querySelector('main')?.getAttribute('data-route') === x, h);
          await page.waitForSelector('main .page h1');
          found.push(...(await leaks(page)).map((l) => `${h}: ${l}`));
        }
        // The task panel with a long title.
        await page.evaluate(() => (location.hash = '#/all?view=table'));
        await page.click('table.tasks tbody tr >> nth=0 >> a');
        await page.waitForSelector('.drawer h2');
        found.push(...(await leaks(page)).map((l) => `drawer: ${l}`));
        expect(found).toEqual([]);
        await page.close();
      }, 120_000);
});

describe('favicon', () => {
  it('is the mark tile: 3 PNG images as data: URLs, each with its declared size', async () => {
    const page = await browser.newPage();
    await page.goto(`file://${DIST}`);
    await page.waitForSelector('.gate h1');
    const icons = await page.$$eval('link[rel="icon"], link[rel="apple-touch-icon"]', (links) =>
      Promise.all(
        (links as HTMLLinkElement[]).map(async (l) => {
          const img = new Image();
          img.src = l.href;
          await img.decode();
          return { rel: l.rel, sizes: l.getAttribute('sizes'), data: l.href.startsWith('data:image/png;base64,'), size: `${img.naturalWidth}x${img.naturalHeight}` };
        }),
      ),
    );
    expect(icons).toEqual([
      { rel: 'icon', sizes: '16x16', data: true, size: '16x16' },
      { rel: 'icon', sizes: '32x32', data: true, size: '32x32' },
      { rel: 'apple-touch-icon', sizes: '180x180', data: true, size: '180x180' },
    ]);
    // The tile has the chrome color, and the block has the bright signal color (teal, #4cc4c2).
    const px = await page.evaluate(async (href) => {
      const img = new Image();
      img.src = href!;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = c.height = 180;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const at = (x: number, y: number) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3));
      return { tile: at(20, 160), block: at(143, 90) };
    }, await page.getAttribute('link[rel="apple-touch-icon"]', 'href'));
    expect(px).toEqual({ tile: [0x1b, 0x1c, 0x1d], block: [0x4c, 0xc4, 0xc2] });
    await page.close();
  });
});
