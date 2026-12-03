// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// End-to-end tests of the master key file (ADR 0016): a key file that another app stored in the
// shared IndexedDB database `oplog-keys` works in this app, with a key of this app. Real flow over
// http://127.0.0.1 with OPFS instead of the native dialogs. Synthetic data only. Run: npm run test:e2e
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createMasterKeyFile, deriveAppKey, fingerprint, type MasterKeyFile, PBKDF2_MIN_ITERATIONS, unlockMaster } from 'oplog-core';
import { chromium, type Browser, type Page } from 'playwright-core';
import { APP_ID } from '../../src/domain/constants';

const DIST = resolve('dist/index.html');
const CHROMIUM = process.env.CHROMIUM ?? '/usr/bin/chromium';
const PASS_A = 'sdílené-heslo-789';
const PASS_B = 'jiné-heslo-12345';
let browser: Browser;
let server: Server;
let url = '';

beforeAll(async () => {
  browser = await chromium.launch({ executablePath: CHROMIUM });
  const html = readFileSync(DIST, 'utf8');
  server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
});
afterAll(async () => {
  await browser?.close();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
});

function watch(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
}

const STUBS = () => {
  const opfs = () => navigator.storage.getDirectory();
  (window as any).showDirectoryPicker = async () => {
    const d = await (await opfs()).getDirectoryHandle('shared', { create: true });
    await d.getDirectoryHandle('app', { create: true });
    return d;
  };
  (window as any).showSaveFilePicker = async (o: { suggestedName: string }) => (await (await opfs()).getDirectoryHandle('personal', { create: true })).getFileHandle(o.suggestedName, { create: true });
  (window as any).showOpenFilePicker = async () => [await (await (await opfs()).getDirectoryHandle('personal', { create: true })).getFileHandle(localStorage.getItem('e2e-open') ?? '')];
};

/** Stores a master key file as another app does (src/app/idb.ts: database `oplog-keys`). */
const storeAsOtherApp = (page: Page, file: MasterKeyFile) =>
  page.evaluate(
    (f) =>
      new Promise<void>((res, rej) => {
        const r = indexedDB.open('oplog-keys', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onerror = () => rej(r.error);
        r.onsuccess = () => {
          const t = r.result.transaction('kv', 'readwrite');
          t.objectStore('kv').put(f, 'masterKeyFile');
          t.oncomplete = () => (r.result.close(), res());
          t.onerror = () => rej(t.error);
        };
      }),
    file,
  );

/** The stored copy of the master key file. */
const storedKey = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<unknown>((res, rej) => {
        const r = indexedDB.open('oplog-keys');
        r.onerror = () => rej(r.error);
        r.onsuccess = () => {
          const q = r.result.transaction('kv').objectStore('kv').get('masterKeyFile');
          q.onsuccess = () => (r.result.close(), res(q.result));
          q.onerror = () => rej(q.error);
        };
      }),
  );

/** Elements of the start screen that are wider than their box, or a page that scrolls sideways. */
const overflows = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push('page scrolls sideways');
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('.gate-box, .gate-box *')))
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible' && el.clientWidth > 0) out.push(`${el.tagName.toLowerCase()}.${el.className}`);
    return out;
  });

const trustRoot = (page: Page) =>
  page.evaluate(async () => JSON.parse(await (await (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('shared')).getDirectoryHandle('app')).getFileHandle('trust-root.json')).getFile()).text()));

describe('master key file of all apps', () => {
  it('creates an installation with a key file of another app; the key of this app is not the key of the other app', async () => {
    const file = await createMasterKeyFile(PASS_A, 'Sdílená Uživatelka', new Date(), PBKDF2_MIN_ITERATIONS);
    const master = await unlockMaster(file, PASS_A);
    const mine = await deriveAppKey(master, APP_ID);
    const other = await deriveAppKey(master, 'system-vzdelavani');
    expect(mine.keyId).not.toBe(other.keyId);

    const ctx = await browser.newContext();
    await ctx.addInitScript(STUBS);
    const page = await ctx.newPage();
    const errors = watch(page);
    try {
      await page.goto(url);
      await page.waitForSelector('button:has-text("Vybrat složku")');
      await storeAsOtherApp(page, file);
      await page.click('button:has-text("Vybrat složku")');

      // An empty folder does not show a passphrase form at once: it can be a folder that OneDrive did
      // not sync yet. "Změnit složku" is the primary button.
      await page.waitForSelector('h1:has-text("Nová instalace")');
      expect(await page.locator('input[type=password]').count()).toBe(0);
      expect(await page.locator('button.btn-primary:has-text("Změnit složku")').count()).toBe(1);

      // "Vytvořit novou instalaci" warns that a new key file replaces the stored key, and "Zpět" returns.
      await page.click('button:has-text("Vytvořit novou instalaci")');
      await page.waitForSelector('.note:has-text("V tomto prohlížeči už soubor s klíčem máte.")');
      await page.click('button:has-text("Zpět")');
      await page.waitForSelector('button:has-text("Vytvořit instalaci s tímto klíčem")');
      expect(await page.locator('input[type=password]').count()).toBe(0);

      // A new installation with the stored key. This app does not know its key ID yet: no fingerprint.
      await page.click('button:has-text("Vytvořit instalaci s tímto klíčem")');
      await page.waitForSelector('h1:has-text("Nová instalace s vaším klíčem")');
      expect(await page.textContent('.gate-box')).toContain('Sdílená Uživatelka');
      expect(await page.locator('.gate-box p code').count()).toBe(0);
      await page.fill('input[type=password]', 'wrong-passphrase');
      await page.click('button:has-text("Vytvořit instalaci s tímto klíčem")');
      await page.waitForSelector('.error:has-text("Nesprávné heslo")', { timeout: 30_000 });
      await page.fill('input[type=password]', PASS_A);
      await page.click('button:has-text("Vytvořit instalaci s tímto klíčem")');
      await page.waitForSelector('main .page h1:has-text("Všechny úkoly")', { timeout: 30_000 });

      // The trust root has the key of this app. The stored copy is still the file of the other app.
      const tr = await trustRoot(page);
      expect(tr.roots).toHaveLength(1);
      expect(tr.roots[0].keyId).toBe(mine.keyId);
      expect(tr.roots[0].publicKey).toBe(mine.publicKey);
      expect(tr.roots[0].displayName).toBe('Sdílená Uživatelka');
      expect(await storedKey(page)).toEqual(file);

      // After a reload, the unlock screen shows the fingerprint of the key of this app.
      await page.reload();
      await page.waitForSelector('h1:has-text("Odemknout")');
      expect(await page.textContent('.gate-box p code')).toBe(fingerprint(mine.keyId));
      await page.fill('input[type=password]', PASS_A);
      await page.click('button:has-text("Odemknout")');
      await page.waitForSelector('main .page h1', { timeout: 30_000 });
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  }, 90_000);

  it('an opened key file replaces the stored copy only after its unlock; the create step warns about the replacement', async () => {
    const a = await createMasterKeyFile(PASS_A, 'Alena Adminová', new Date(), PBKDF2_MIN_ITERATIONS);
    const b = await createMasterKeyFile(PASS_B, 'Petr Dvořák', new Date(), PBKDF2_MIN_ITERATIONS);
    const ctx = await browser.newContext();
    await ctx.addInitScript(STUBS);
    const page = await ctx.newPage();
    const errors = watch(page);
    try {
      await page.goto(url);
      await page.waitForSelector('button:has-text("Vybrat složku")');
      await storeAsOtherApp(page, a);
      await page.click('button:has-text("Vybrat složku")');
      await page.click('button:has-text("Vytvořit instalaci s tímto klíčem")');
      await page.fill('input[type=password]', PASS_A);
      await page.click('button:has-text("Vytvořit instalaci s tímto klíčem")');
      await page.waitForSelector('main .page h1:has-text("Všechny úkoly")', { timeout: 30_000 });
      // The key file of another user in the personal folder.
      await page.evaluate(async (text) => {
        const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('personal', { create: true });
        const w = await (await d.getFileHandle('petr-dvorak.oplogkey.json', { create: true })).createWritable();
        await w.write(text);
        await w.close();
        localStorage.setItem('e2e-open', 'petr-dvorak.oplogkey.json');
      }, JSON.stringify(b));

      // The create step says that a new key file replaces the stored key in all apps.
      await page.reload();
      await page.click('button:has-text("Použít jiný klíč")');
      await page.click('button:has-text("Jsem nový uživatel")');
      await page.waitForSelector('.note:has-text("V tomto prohlížeči už soubor s klíčem máte.")');
      // "Zpět" leads to the stored key, as the note says (also after "Použít jiný klíč").
      await page.click('button:has-text("Zpět")');
      await page.waitForSelector('h1:has-text("Odemknout")');
      expect(await page.textContent('.gate-box')).toContain('Alena Adminová');

      // Open the file of Petr: the stored copy changes only after the unlock.
      await page.reload();
      await page.click('button:has-text("Použít jiný klíč")');
      await page.click('button:has-text("Otevřít soubor s klíčem")');
      await page.waitForSelector('h1:has-text("Odemknout")');
      expect(await storedKey(page)).toEqual(a);
      await page.fill('input[type=password]', PASS_B);
      await page.click('button:has-text("Odemknout")');
      await page.waitForSelector('button:has-text("Odeslat žádost")', { timeout: 30_000 });
      expect(await storedKey(page)).toEqual(b);
      // Petr waits for the approval. After a reload, the app offers the key of Petr, with the
      // fingerprint of the key of this app, without a new selection of the file.
      const petr = await deriveAppKey(await unlockMaster(b, PASS_B), APP_ID);
      await page.reload();
      await page.waitForSelector('h1:has-text("Odemknout")');
      expect(await page.textContent('.gate-box')).toContain('Petr Dvořák');
      expect(await page.textContent('.gate-box p code')).toBe(fingerprint(petr.keyId));
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  }, 90_000);

  it('a stored value that this app cannot use: the create step warns that a new key file replaces it', async () => {
    const ctx = await browser.newContext();
    await ctx.addInitScript(STUBS);
    const page = await ctx.newPage();
    const errors = watch(page);
    try {
      await page.goto(url);
      await page.waitForSelector('button:has-text("Vybrat složku")');
      await storeAsOtherApp(page, { format: 'oplog-master-key', v: 2 } as unknown as MasterKeyFile); // a newer format
      await page.click('button:has-text("Vybrat složku")');
      await page.click('button:has-text("Vytvořit novou instalaci")');
      await page.waitForSelector('.note:has-text("V tomto prohlížeči je uložený soubor s klíčem, který tato aplikace neumí použít")');
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  }, 90_000);

  it('layout: the new start screens do not overflow at 1000, 1400 and 1920 px with a long name', async () => {
    const file = await createMasterKeyFile(PASS_A, 'Uživatelka s opravdu velmi dlouhým jménem a ještě delším příjmením Nováková', new Date(), PBKDF2_MIN_ITERATIONS);
    const ctx = await browser.newContext();
    await ctx.addInitScript(STUBS);
    const page = await ctx.newPage();
    try {
      await page.goto(url);
      await page.waitForSelector('button:has-text("Vybrat složku")');
      await storeAsOtherApp(page, file);
      await page.click('button:has-text("Vybrat složku")');
      await page.waitForSelector('h1:has-text("Nová instalace")');
      const problems: string[] = [];
      for (const width of [1000, 1400, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        for (const p of await overflows(page)) problems.push(`${width} install: ${p}`);
        await page.click('button:has-text("Vytvořit instalaci s tímto klíčem")');
        await page.waitForSelector('h1:has-text("Nová instalace s vaším klíčem")');
        for (const p of await overflows(page)) problems.push(`${width} setup: ${p}`);
        await page.click('button:has-text("Zpět")');
        await page.click('button:has-text("Vytvořit novou instalaci")');
        await page.waitForSelector('.note:has-text("V tomto prohlížeči už soubor s klíčem máte.")');
        for (const p of await overflows(page)) problems.push(`${width} create: ${p}`);
        await page.click('button:has-text("Zpět")');
        await page.waitForSelector('h1:has-text("Nová instalace")');
      }
      expect(problems).toEqual([]);
    } finally {
      await ctx.close();
    }
  }, 90_000);
});
