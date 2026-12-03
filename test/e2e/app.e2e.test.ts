// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// End-to-end UI tests with Chromium (playwright-core). Run: npm run test:e2e
// All data is synthetic (demo mode, or a new empty OPFS folder).
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { generateSigningKey, MemoryStorage, signBytes } from 'oplog-core';
import { rawOp } from '../helpers';

const DIST = resolve('dist/index.html');
const CHROMIUM = process.env.CHROMIUM ?? '/usr/bin/chromium';
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ executablePath: CHROMIUM });
});
afterAll(async () => browser?.close());

function watch(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('request', (r) => {
    if (!/^(file|data|blob|http:\/\/127\.0\.0\.1)/.test(r.url())) errors.push(`network request: ${r.url()}`);
  });
  return errors;
}

const toastGone = (page: Page) => page.waitForSelector('.toast-error', { state: 'detached', timeout: 1 }).catch(() => undefined);

describe('demo mode over file://', () => {
  it('creates, edits, completes and verifies a task; search, table, keyboard and admin pages work', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = watch(page);
    await page.goto(`file://${DIST}?demo=petr#/all`);
    await page.waitForSelector('.board');

    // New task with the keyboard shortcut N.
    await page.keyboard.press('n');
    await page.waitForSelector('dialog[open] h2:has-text("Nový úkol")');
    await page.fill('dialog input[type=text]', 'Připravit školení e2e');
    await page.fill('dialog input[type=date]', '2030-01-15');
    await page.check('dialog label:has-text("Eva Nová") input');
    await page.check('dialog label:has-text("faktury") input');
    await page.click('dialog button:has-text("Vytvořit")');
    await page.waitForSelector('.drawer h2:has-text("Připravit školení e2e")');
    expect(await page.textContent('.drawer .task-head .status')).toContain('Přiřazeno');
    expect(await page.textContent('.drawer .task-head')).toContain('15. 1. 2030');

    // Subtask, comment with markdown and an unsafe link.
    await page.fill('.drawer input[placeholder="Přidat podúkol"]', 'Rezervovat místnost');
    await page.press('.drawer input[placeholder="Přidat podúkol"]', 'Enter');
    await page.waitForSelector('.drawer .subtasks li:has-text("Rezervovat místnost")');
    await page.fill('.drawer textarea[placeholder^="Napsat komentář"]', '**Důležité**: viz [web](https://example.invalid/a) a [x](javascript:alert(1)) @Eva Nová');
    await page.click('.drawer button:has-text("Odeslat")');
    await page.waitForSelector('.drawer .comments strong:has-text("Důležité")');
    const hrefs = await page.$$eval('.drawer .comments a', (as) => as.map((a) => [a.getAttribute('href'), a.getAttribute('rel')]));
    expect(hrefs).toEqual([['https://example.invalid/a', 'noopener noreferrer']]);

    // Mark done: the dialog warns about the open subtask.
    await page.click('.drawer .task-head button:has-text("Hotovo")');
    await page.waitForSelector('dialog[open] .warn:has-text("1 z 1")');
    // The focus starts on the first field, not on the close button of the dialog header.
    expect(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.type)).toBe('date');
    // The close button of the header closes the dialog and writes nothing.
    await page.click('dialog[open] .dialog-head button[aria-label="Zavřít"]');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    expect(await page.textContent('.drawer .task-head .status')).toContain('Přiřazeno');
    await page.click('.drawer .task-head button:has-text("Hotovo")');
    await page.waitForSelector('dialog[open] .warn:has-text("1 z 1")');
    await page.click('dialog[open] button.btn-primary');
    await page.waitForSelector('.drawer .task-head .status:has-text("Hotovo")');
    // Petr is not a verifier: no "Zkontrolováno" button.
    expect(await page.locator('.drawer .task-head button:has-text("Zkontrolováno")').count()).toBe(0);

    // Esc closes the panel. Search without diacritics. Table view.
    await page.keyboard.press('Escape');
    await page.waitForSelector('.drawer', { state: 'detached' });
    await page.keyboard.press('/');
    await page.keyboard.type('skoleni e2e');
    await page.waitForFunction(() => document.querySelectorAll('.task').length === 1);
    await page.click('.segmented button:has-text("Tabulka")');
    await page.waitForSelector('table.tasks td a:has-text("Připravit školení e2e")');
    expect(await page.locator('.filter-chips .filter-chip').count()).toBe(1);
    await page.click('.filter-chips button:has-text("Zrušit filtry")');
    await page.waitForFunction(() => document.querySelectorAll('table.tasks tbody tr').length > 5);

    // Switch the demo user to Věra (verifier) and verify the task.
    await page.selectOption('.me select', 'u-vera');
    await page.waitForSelector('nav a:has-text("Ke kontrole")');
    await page.click('nav a:has-text("Ke kontrole")');
    await page.click('[data-task]:has-text("Připravit školení e2e")');
    await page.click('.drawer .task-head button:has-text("Zkontrolováno")');
    await page.waitForSelector('.drawer .task-head .status:has-text("Zkontrolováno")');
    await page.waitForSelector('.drawer .note:has-text("Změny jsou možné až poté")');

    // Admin pages (Alena) open without errors.
    await page.selectOption('.me select', 'u-alena');
    for (const p of ['users', 'enroll', 'tags', 'settings', 'checkpoints', 'trash', 'audit', 'integrity']) {
      await page.evaluate((h) => (location.hash = h), `#/admin/${p}`);
      await page.waitForSelector('main .page h1');
    }
    await page.evaluate(() => (location.hash = '#/admin/trash'));
    await page.click('.trash button:has-text("Obnovit z koše")');
    await page.waitForSelector('.trash li', { state: 'detached' });
    await toastGone(page);
    expect(errors).toEqual([]);
    await page.close();
  }, 120_000);

  it('a user without admin rights sees no admin menu and no admin page', async () => {
    const page = await browser.newPage();
    const errors = watch(page);
    await page.goto(`file://${DIST}?demo=eva#/admin/users`);
    await page.waitForSelector('main');
    expect(await page.locator('nav .side-head').count()).toBe(0);
    await page.waitForSelector('text=Tuto stránku může otevřít jen správce.');
    expect(errors).toEqual([]);
    await page.close();
  });
});

describe('real flow with a folder (OPFS instead of the native dialogs, http://127.0.0.1)', () => {
  let server: Server;
  let url = '';
  beforeAll(async () => {
    const html = readFileSync(DIST, 'utf8');
    // "?sandbox": the page is sandboxed, as in the file preview of SharePoint on the web.
    server = createServer((req, res) =>
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(req.url?.includes('sandbox') ? { 'content-security-policy': 'sandbox allow-scripts' } : {}) }).end(html),
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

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

  it('the key file is saved first: a cancel or the shared folder is refused, and nothing is written', async () => {
    const ctx = await browser.newContext();
    await ctx.addInitScript(STUBS);
    // The save picker: 1st call cancelled, 2nd call inside the shared folder, 3rd call in the personal folder.
    await ctx.addInitScript(() => {
      const orig = (window as any).showSaveFilePicker;
      let n = 0;
      (window as any).showSaveFilePicker = async (o: { suggestedName: string }) => {
        n++;
        if (n === 1) throw new DOMException('cancelled', 'AbortError');
        if (n === 2) return (await (await navigator.storage.getDirectory()).getDirectoryHandle('shared', { create: true })).getFileHandle(o.suggestedName, { create: true });
        return orig(o);
      };
    });
    const page = await ctx.newPage();
    const errors = watch(page);
    await page.goto(url);
    await page.click('button:has-text("Vybrat složku")');
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.fill('label:has-text("Vaše jméno") input', 'Alena Adminová');
    await page.fill('label:has-text("alespoň 12") input', 'heslo-pro-test-1');
    await page.fill('label:has-text("Heslo znovu") input', 'heslo-pro-test-1');
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.waitForSelector('.error:has-text("nebyl uložen")');
    const files = () =>
      page.evaluate(async () => {
        const out: string[] = [];
        const shared = await (await navigator.storage.getDirectory()).getDirectoryHandle('shared', { create: true });
        for await (const [n] of (shared as any).entries()) out.push(n);
        const app = await shared.getDirectoryHandle('app', { create: true });
        for await (const [n] of (app as any).entries()) out.push(`app/${n}`);
        return out.sort();
      });
    expect(await files()).toEqual(['app']);
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.waitForSelector('.error:has-text("nesmí být ve sdílené složce")');
    expect(await files()).toEqual(['app']);
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.waitForSelector('main .page h1:has-text("Všechny úkoly")');
    expect(await files()).toEqual(['app', 'app/trust-root.json']);
    expect(errors).toEqual([]);
    await ctx.close();
  }, 60_000);

  it('bootstrap of the first admin, enrollment of a user, approval with the fingerprint', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(STUBS);
    const page = await ctx.newPage();
    const errors = watch(page);
    await page.goto(url);
    await page.click('button:has-text("Vybrat složku")');
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.fill('label:has-text("Vaše jméno") input', 'Alena Adminová');
    await page.fill('label:has-text("alespoň 12") input', 'heslo-pro-test-1');
    await page.fill('label:has-text("Heslo znovu") input', 'heslo-pro-test-1');
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.waitForSelector('main .page h1:has-text("Všechny úkoly")');
    await page.waitForSelector('text=Žádné úkoly v tomto zobrazení.');
    await page.keyboard.press('n');
    await page.fill('dialog input[type=text]', 'První úkol');
    await page.click('dialog button:has-text("Vytvořit")');
    await page.waitForSelector('.drawer h2:has-text("První úkol")');
    // After the dialog, the focus is in the new task panel.
    await page.waitForFunction(() => document.activeElement?.closest('.drawer') !== null);

    // A new user on the same computer (the same OPFS): a new key and a request.
    await page.reload();
    await page.click('button:has-text("Použít jiný klíč")');
    await page.click('button:has-text("Jsem nový uživatel")');
    await page.fill('label:has-text("Vaše jméno") input', 'Petr Dvořák');
    await page.fill('label:has-text("alespoň 12") input', 'heslo-petr-12345');
    await page.fill('label:has-text("Heslo znovu") input', 'heslo-petr-12345');
    await page.click('button:has-text("Vytvořit a uložit klíč")');
    await page.waitForSelector('.fingerprint.big');
    const fp = (await page.textContent('.fingerprint.big'))!.trim();
    expect(fp).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){4}$/);

    // The admin opens the own key file and approves the request.
    await page.evaluate(() => localStorage.setItem('e2e-open', 'alena-adminova.oplogkey.json'));
    await page.reload();
    await page.click('button:has-text("Použít jiný klíč")');
    await page.click('button:has-text("Otevřít soubor s klíčem")');
    await page.fill('input[type=password]', 'heslo-pro-test-1');
    await page.click('button:has-text("Odemknout")');
    await page.waitForSelector('main .page h1');
    await page.evaluate(() => (location.hash = '#/admin/enroll'));
    await page.waitForSelector(`.enroll .fingerprint:has-text("${fp}")`);
    await page.click('.enroll button:has-text("Schválit")');
    await page.waitForSelector('.enroll.done');

    // Petr opens his key and works.
    await page.evaluate(() => localStorage.setItem('e2e-open', 'petr-dvorak.oplogkey.json'));
    await page.reload();
    await page.click('button:has-text("Použít jiný klíč")');
    await page.click('button:has-text("Otevřít soubor s klíčem")');
    await page.fill('input[type=password]', 'heslo-petr-12345');
    await page.click('button:has-text("Odemknout")');
    // The URL still has the admin page of the last session: Petr is not an admin.
    await page.waitForSelector('text=Tuto stránku může otevřít jen správce.');
    await page.evaluate(() => (location.hash = '#/all'));
    await page.waitForSelector('[data-task]:has-text("První úkol")');
    expect(await page.locator('nav .side-head').count()).toBe(0);

    // Petr comments on the task of Alena. Alena gets 1 notification (after her first start).
    await page.click(`[data-task]:has-text("První úkol")`);
    await page.fill('.drawer textarea[placeholder^="Napsat komentář"]', 'Hotovo zítra.');
    await page.click('.drawer button:has-text("Odeslat")');
    await page.waitForSelector('.drawer .comments li:has-text("Hotovo zítra.")');
    const unlockAlena = async () => {
      await page.evaluate(() => localStorage.setItem('e2e-open', 'alena-adminova.oplogkey.json'));
      await page.evaluate(() => (location.hash = '#/all'));
      await page.reload();
      await page.click('button:has-text("Použít jiný klíč")');
      await page.click('button:has-text("Otevřít soubor s klíčem")');
      await page.fill('input[type=password]', 'heslo-pro-test-1');
      await page.click('button:has-text("Odemknout")');
      await page.waitForSelector('.bell[data-ready]');
    };
    await unlockAlena();
    await page.waitForSelector('.bell-n');
    expect(await page.textContent('.bell-n')).toBe('1');
    expect(await page.getAttribute('.bell button', 'aria-label')).toBe('Upozornění: 1 nepřečtené');
    await page.click('.bell button');
    await page.click('#notif-list button:has-text("Označit vše jako přečtené")');
    await page.waitForSelector('.bell-n', { state: 'detached' });
    // The read state is saved (encrypted) and stays after a new start. Wait until no save is pending.
    await page.waitForSelector('.bell[data-saved]');
    await unlockAlena();
    await page.waitForSelector('.bell[data-ready]');
    expect(await page.locator('.bell-n').count()).toBe(0);

    // FileSystemObserver: an unknown file in the shared folder shows in the integrity view within
    // seconds. Polling cannot find it so fast (a quick scan does not list new folders; a full scan
    // runs at every 8th poll, 2 minutes).
    if (await page.evaluate(() => 'FileSystemObserver' in window)) {
      expect(await page.locator('nav a[href="#/admin/integrity"] .badge').count()).toBe(0);
      await page.evaluate(async () => {
        const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('shared');
        const dir = await (await (await root.getDirectoryHandle('data')).getDirectoryHandle('ops')).getDirectoryHandle('neznamy', { create: true });
        const w = await (await dir.getFileHandle('kopie.json', { create: true })).createWritable();
        await w.write('{}');
        await w.close();
      });
      await page.waitForSelector('nav a[href="#/admin/integrity"] .badge', { timeout: 5000 });
    } else console.warn('FileSystemObserver is not available in this Chromium: the check is skipped');
    expect(errors).toEqual([]);
    await ctx.close();
  }, 120_000);

  it('a new request file shows in Správa → Žádosti while the page is open (poll and button); unsaved text does not block the lock', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(STUBS);
    const page = await ctx.newPage();
    const errors = watch(page);
    await page.goto(url);
    await page.click('button:has-text("Vybrat složku")');
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.fill('label:has-text("Vaše jméno") input', 'Alena Adminová');
    await page.fill('label:has-text("alespoň 12") input', 'heslo-pro-test-1');
    await page.fill('label:has-text("Heslo znovu") input', 'heslo-pro-test-1');
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.waitForSelector('main .page h1:has-text("Všechny úkoly")');
    await page.evaluate(() => (location.hash = '#/admin/enroll'));
    await page.waitForSelector('text=Žádné čekající žádosti o přístup.');
    // A request file arrives (for example by the OneDrive sync). It is not an op. The content
    // is not a valid request: the list shows it as invalid, and that is sufficient here.
    const put = (name: string) =>
      page.evaluate(async (n) => {
        const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('shared');
        const dir = await root.getDirectoryHandle('enroll', { create: true });
        const w = await (await dir.getFileHandle(n, { create: true })).createWritable();
        await w.write('{}');
        await w.close();
      }, name);
    await put('pozadavek-1.json');
    // The page reads the list again at the next poll (15 s by default).
    await page.waitForSelector('.enroll.invalid:has-text("pozadavek-1.json")', { timeout: 25_000 });
    // The button reads the list at once.
    await put('pozadavek-2.json');
    await page.click('button:has-text("Načíst žádosti znovu")');
    await page.waitForSelector('.enroll.invalid:has-text("pozadavek-2.json")', { timeout: 3000 });
    // Unsaved text in the task panel does not block the lock button.
    await page.evaluate(() => (location.hash = '#/all'));
    await page.keyboard.press('n');
    await page.fill('dialog input[type=text]', 'Úkol se zámkem');
    await page.click('dialog button:has-text("Vytvořit")');
    await page.waitForSelector('.drawer h2:has-text("Úkol se zámkem")');
    await page.fill('.drawer textarea[placeholder^="Napsat komentář"]', 'Rozepsáno');
    // The panel covers the right part of the top bar: send a mouse click event (detail 1).
    await page.dispatchEvent('header button:has-text("Zamknout")', 'click', { detail: 1 });
    await page.waitForSelector('main.gate');
    expect(errors).toEqual([]);
    await ctx.close();
  }, 90_000);

  it('a changed trust root stays an issue after a reload until the admin confirms it; a damaged trust root stops the start', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(STUBS);
    const page = await ctx.newPage();
    const errors = watch(page);
    await page.goto(url);
    await page.click('button:has-text("Vybrat složku")');
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.fill('label:has-text("Vaše jméno") input', 'Alena Adminová');
    await page.fill('label:has-text("alespoň 12") input', 'heslo-pro-test-1');
    await page.fill('label:has-text("Heslo znovu") input', 'heslo-pro-test-1');
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.waitForSelector('main .page h1:has-text("Všechny úkoly")');
    // The number of root admins in the known trust root that the browser stored for the folder.
    const knownRoots = () =>
      page.evaluate(
        () =>
          new Promise<number>((res, rej) => {
            const r = indexedDB.open('mytasker');
            r.onerror = () => rej(r.error);
            r.onsuccess = () => {
              const q = r.result.transaction('kv').objectStore('kv').get('knownTrustRoots');
              q.onsuccess = () => {
                r.result.close();
                res((q.result as { trustRoot: { roots: unknown[] } }[] | undefined)?.[0]?.trustRoot.roots.length ?? 0);
              };
            };
          }),
      );
    // The first start in this browser stores the known trust root.
    await vi.waitFor(async () => expect(await knownRoots()).toBe(1), { timeout: 10_000 });
    const setTrustRoot = (text: string | null) =>
      page.evaluate(async (t) => {
        const app = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('shared')).getDirectoryHandle('app');
        if (t === null) {
          const tr = JSON.parse(await (await (await app.getFileHandle('trust-root.json')).getFile()).text());
          tr.roots.push({ userId: 'u-druhy', displayName: 'Druhý Správce', keyId: 'kaaaaaaaaaaaaaaaaaaaaaaaa', alg: 'Ed25519', publicKey: 'x', cutoffs: null });
          t = JSON.stringify(tr, null, 2);
        }
        await app.removeEntry('trust-root.json');
        const w = await (await app.getFileHandle('trust-root.json', { create: true })).createWritable();
        await w.write(t);
        await w.close();
      }, text);
    const unlock = async () => {
      await page.evaluate(() => localStorage.setItem('e2e-open', 'alena-adminova.oplogkey.json'));
      await page.reload();
      // Always open the key file of Alena: the stored key can be the key of another user.
      await page.click('button:has-text("Použít jiný klíč")');
      await page.click('button:has-text("Otevřít soubor s klíčem")');
      await page.fill('input[type=password]', 'heslo-pro-test-1');
      await page.click('button:has-text("Odemknout")');
      await page.waitForSelector('main .page h1');
    };
    const good = await page.evaluate(async () => (await (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('shared')).getDirectoryHandle('app')).getFileHandle('trust-root.json')).getFile()).text());
    await setTrustRoot(null);
    // A reload finds no cache (its ID depends on the file), but the known trust root of the folder.
    await page.evaluate(() => (location.hash = '#/all'));
    await unlock();
    // The admin sees a notice on each page, and the issue in the integrity view.
    await page.waitForSelector('.trust-banner a[href="#/admin/integrity"]');
    await page.click('.trust-banner a');
    await page.waitForSelector('.issue-group h2:has-text("Kořen důvěry")');
    await page.waitForSelector('.trust-diff tr.trust-added:has-text("Druhý Správce"):has-text("u-druhy")');
    await page.waitForSelector('.trust-diff tr.trust-same:has-text("Alena Adminová")');
    await unlock();
    await page.waitForSelector('.trust-banner');

    // A new user in this browser (the same folder) sees the change in the waiting step.
    await page.reload();
    await page.click('button:has-text("Použít jiný klíč")');
    await page.click('button:has-text("Jsem nový uživatel")');
    await page.fill('label:has-text("Vaše jméno") input', 'Petr Dvořák');
    await page.fill('label:has-text("alespoň 12") input', 'heslo-petr-12345');
    await page.fill('label:has-text("Heslo znovu") input', 'heslo-petr-12345');
    await page.click('button:has-text("Vytvořit a uložit klíč")');
    await page.waitForSelector('.fingerprint.big');
    await page.waitForSelector('[role=alert]:has-text("Nevytvářejte nový klíč")');
    expect(await page.textContent('[role=alert]')).toContain('Druhý Správce');

    // The admin confirms. The known trust root is saved at once.
    await page.evaluate(() => (location.hash = '#/admin/integrity'));
    await unlock();
    await page.click('.issue-group button:has-text("Potvrdit kořen důvěry")');
    await page.waitForSelector('text=Žádné problémy.');
    expect(await page.locator('.trust-banner').count()).toBe(0);
    await vi.waitFor(async () => expect(await knownRoots()).toBe(2), { timeout: 10_000 });
    await unlock();
    await page.waitForSelector('text=Žádné problémy.');
    expect(await page.locator('.trust-banner').count()).toBe(0);

    // An empty file (for example of a write that failed) is not a new installation.
    await setTrustRoot('');
    await page.reload();
    await page.waitForSelector('h1:has-text("Kořen důvěry je poškozený")');
    expect(await page.locator('button:has-text("Vytvořit novou instalaci")').count()).toBe(0);
    await setTrustRoot(good);
    await page.click('button:has-text("Zkusit znovu")');
    await page.waitForSelector('input[type=password]');
    expect(errors).toEqual([]);
    await ctx.close();
  }, 180_000);

  it('hand-made ops with bad data (key that nobody approved, wallTime that is not a date) do not break the task panel or the audit', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(STUBS);
    const page = await ctx.newPage();
    const errors = watch(page);
    await page.goto(url);
    await page.click('button:has-text("Vybrat složku")');
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.fill('label:has-text("Vaše jméno") input', 'Alena Adminová');
    await page.fill('label:has-text("alespoň 12") input', 'heslo-pro-test-1');
    await page.fill('label:has-text("Heslo znovu") input', 'heslo-pro-test-1');
    await page.click('button:has-text("Vytvořit novou instalaci")');
    await page.waitForSelector('main .page h1:has-text("Všechny úkoly")');
    await page.keyboard.press('n');
    await page.fill('dialog input[type=text]', 'Objednat toner');
    await page.click('dialog button:has-text("Vytvořit")');
    await page.waitForSelector('.drawer h2:has-text("Objednat toner")');
    const taskId = (await page.getAttribute('[data-task]', 'data-task'))!;

    // Signed ops of a key that nobody approved. Its own AddKey (rejected) makes the public key known,
    // so the replay checks the signatures and keeps the ops in the audit log as rejected.
    const k = await generateSigningKey();
    const mallory = { name: 'mallory', keyId: k.keyId, signer: { keyId: k.keyId, sign: (b: Uint8Array) => signBytes(k.privateKey, b) } };
    const mem = new MemoryStorage();
    const hlc = { t: Date.now(), c: 0 };
    await rawOp(mem, mallory, 'roles', 'AddKey', { userId: 'u-mallory', keyId: k.keyId, publicKey: k.publicKey }, hlc);
    await rawOp(mem, mallory, 'data', 'Batch', { ops: [null, { type: 'AddComment', payload: { taskId } }] }, hlc);
    await rawOp(mem, mallory, 'data', 'toString', { id: taskId }, { t: hlc.t + 1, c: 0 }, 'not a date');
    await rawOp(mem, mallory, 'data', '__proto__', { taskId }, { t: hlc.t + 2, c: 0 }, 'not a date');
    const files: { path: string; text: string }[] = [];
    for (const dir of ['roles', 'data'])
      for (const f of (await mem.list(`${dir}/ops/${k.keyId}`)) ?? []) files.push({ path: `${dir}/ops/${k.keyId}/${f.name}`, text: (await mem.read(`${dir}/ops/${k.keyId}/${f.name}`))! });
    expect(files).toHaveLength(4);
    await page.evaluate(async (list) => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('shared');
      for (const { path, text } of list) {
        const parts = path.split('/');
        let d = root;
        for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
        const w = await (await d.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
        await w.write(text);
        await w.close();
      }
    }, files);

    // A new start reads the ops (full scan). The task panel and its history work.
    await page.evaluate(() => localStorage.setItem('e2e-open', 'alena-adminova.oplogkey.json'));
    await page.evaluate((id) => (location.hash = `#/all?task=${encodeURIComponent(id)}`), taskId);
    await page.reload();
    await page.click('button:has-text("Použít jiný klíč")');
    await page.click('button:has-text("Otevřít soubor s klíčem")');
    await page.fill('input[type=password]', 'heslo-pro-test-1');
    await page.click('button:has-text("Odemknout")');
    await page.waitForSelector('.drawer h2:has-text("Objednat toner")');
    await page.click('.drawer [role=tab]#tab-h');
    await page.waitForSelector('.drawer .history li:has-text("toString")');
    expect(await page.textContent('.drawer .history')).toContain('(neplatné datum)');
    expect(await page.textContent('.drawer .history')).toContain('Více změn najednou');

    // The audit page lists the rejected ops, and its filters work.
    await page.evaluate(() => (location.hash = '#/admin/audit'));
    await page.waitForSelector('table.audit tr.rejected:has-text("__proto__")');
    await page.click('table.audit tr.rejected:has-text("toString") button.btn-link');
    await page.waitForSelector('.change-detail');
    await page.selectOption('select[aria-label="Změna"]', 'toString');
    await page.waitForSelector('text=Zobrazena 1 změna');
    await page.fill('input[type=date] >> nth=0', '2020-01-01');
    await page.waitForSelector('text=Žádné změny neodpovídají filtru.');
    expect(await page.locator('.crash').count()).toBe(0);
    // The shell still works: another page opens.
    await page.click('nav a[href="#/all"]');
    await page.waitForSelector('main .page h1:has-text("Všechny úkoly")');
    expect(errors).toEqual([]);
    await ctx.close();
  }, 120_000);

  it('a start that hangs in IndexedDB shows the error screen after 15 s; the reset deletes the saved data', async () => {
    const ctx = await browser.newContext();
    // While "e2e-hang" is set, indexedDB.open never ends (as seen in Edge). While "e2e-hang-delete"
    // is set, indexedDB.deleteDatabase never ends.
    await ctx.addInitScript(() => {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (this: IDBFactory, ...a: Parameters<IDBFactory['open']>) {
        return localStorage.getItem('e2e-hang') ? ({} as IDBOpenDBRequest) : open.apply(this, a);
      };
      const del = IDBFactory.prototype.deleteDatabase;
      IDBFactory.prototype.deleteDatabase = function (this: IDBFactory, ...a: Parameters<IDBFactory['deleteDatabase']>) {
        return localStorage.getItem('e2e-hang-delete') ? ({} as IDBOpenDBRequest) : del.apply(this, a);
      };
    });
    const page = await ctx.newPage();
    const errors = watch(page);
    await page.goto(url);
    await page.waitForSelector('button:has-text("Vybrat složku")');
    // A saved "folder" that is not a folder handle: without the reset, the start shows an error.
    await page.evaluate(
      () =>
        new Promise<void>((res, rej) => {
          const r = indexedDB.open('mytasker', 1);
          r.onsuccess = () => {
            const tx = r.result.transaction('kv', 'readwrite');
            tx.objectStore('kv').put('not a handle', 'rootHandle');
            tx.oncomplete = () => (r.result.close(), res());
            tx.onerror = () => rej(tx.error);
          };
          r.onerror = () => rej(r.error);
        }),
    );
    await page.evaluate(() => localStorage.setItem('e2e-hang', '1'));
    await page.reload();
    await page.waitForSelector('.gate p:has-text("Načítám data")');
    await page.waitForSelector('.gate .error', { timeout: 25_000 });
    expect(await page.textContent('.gate details code')).toContain('saved folder (IndexedDB)');
    expect(await page.locator('.gate .note:has-text("Delete database")').count()).toBe(0);
    const reset = async () => {
      await page.click('button:has-text("Vymazat data aplikace v tomto prohlížeči")');
      await page.click('button:has-text("Vymazat a načíst znovu")');
    };
    // The delete hangs too: after the timeout, the error screen names the reset and shows the manual steps.
    await page.evaluate(() => (localStorage.removeItem('e2e-hang'), localStorage.setItem('e2e-hang-delete', '1')));
    await reset();
    await page.waitForSelector('.gate .note:has-text("Delete database")', { timeout: 25_000 });
    expect(await page.textContent('.gate details code')).toContain('reset of the browser data');
    // The delete works: the start continues without the saved folder.
    await page.evaluate(() => localStorage.removeItem('e2e-hang-delete'));
    await reset();
    await page.waitForSelector('button:has-text("Vybrat složku")');
    expect(errors).toEqual([]);
    await ctx.close();
  }, 90_000);

  it('a sandboxed web page (SharePoint preview) or a blocked folder picker shows how to open the app from the synced folder', async () => {
    const TITLE = '.gate h1:has-text("Otevřete aplikaci ze složky v počítači")';
    let ctx = await browser.newContext();
    let page = await ctx.newPage();
    let errors = watch(page);
    await page.goto(`${url}?sandbox`);
    expect(await page.evaluate(() => window.origin)).toBe('null');
    await page.waitForSelector(TITLE);
    expect(await page.locator('.gate ol li').count()).toBe(4);
    expect(await page.locator('button:has-text("Vybrat složku")').count()).toBe(0);
    expect(errors).toEqual([]);
    await ctx.close();
    // The picker throws SecurityError in a way that the start check does not detect.
    ctx = await browser.newContext();
    await ctx.addInitScript(() => {
      (window as any).showDirectoryPicker = async () => {
        throw new DOMException("Sandboxed documents aren't allowed to show a file picker.", 'SecurityError');
      };
    });
    page = await ctx.newPage();
    errors = watch(page);
    await page.goto(url);
    await page.click('button:has-text("Vybrat složku")');
    await page.waitForSelector(TITLE);
    expect(errors).toEqual([]);
    await ctx.close();
  }, 60_000);
});
