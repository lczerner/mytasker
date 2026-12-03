// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// More UI flows in the demo (synthetic data): attachments, dialogs, delete rules,
// tags, subtasks and the panel state after a switch to another task.
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';

const DIST = resolve('dist/index.html');
let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium' });
});
afterAll(async () => browser?.close());

async function open(user: string, hash = '#/all'): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`file://${DIST}?demo=${user}${hash}`);
  await page.waitForSelector('main .page h1');
  return { page, errors };
}
const task = (page: Page, title: string) => page.click(`[data-task]:has-text("${title}")`);
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fe0def46b80000000049454e44ae426082', 'hex');

describe('more flows (demo over file://)', () => {
  it('attachments: allowed file, blocked HTML, PNG thumbnail, safe download name', async () => {
    const { page, errors } = await open('petr');
    await task(page, 'Objednat toner');
    await page.setInputFiles('.drawer input[type=file]', { name: 'objednavka.txt', mimeType: 'text/plain', buffer: Buffer.from('obsah') });
    await page.waitForSelector('.drawer .files li:has-text("objednavka.txt")');
    await page.setInputFiles('.drawer input[type=file]', { name: 'stranka.HTML', mimeType: 'text/html', buffer: Buffer.from('<script>x</script>') });
    await page.waitForSelector('.toast-error:has-text("nelze přiložit")');
    expect(await page.locator('.drawer .files li:has-text("stranka")').count()).toBe(0);
    await page.setInputFiles('.drawer input[type=file]', { name: 'foto.png', mimeType: 'image/png', buffer: PNG });
    await page.waitForSelector('.drawer .files img.thumb');
    await page.setInputFiles('.drawer input[type=file]', { name: 'skript.js', mimeType: 'text/javascript', buffer: Buffer.from('alert(1)') });
    await page.waitForSelector('.drawer .files li:has-text("skript.js")');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.drawer .files li:has-text("skript.js") button:has-text("Stáhnout")')]);
    expect(dl.suggestedFilename()).toBe('skript.js.txt');
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('dialogs: return with a reason, resume, reopen and delete; delete rules', async () => {
    // Věra returns the done report with a reason.
    let { page, errors } = await open('vera');
    await task(page, 'Čtvrtletní zpráva o nákladech');
    await page.waitForSelector('.drawer h2:has-text("Čtvrtletní zpráva")');
    await page.click('.drawer .task-head button:has-text("Vrátit k přepracování")');
    await page.fill('dialog[open] textarea', 'Chybí srovnání s minulým rokem.');
    await page.click('dialog[open] button.btn-primary');
    await page.waitForSelector('.drawer .task-head .status:has-text("Přiřazeno")');
    await page.waitForSelector('.drawer .comments li.return:has-text("Chybí srovnání")');
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
    await page.close();

    ({ page, errors } = await open('alena'));
    // Resume a postponed task with a new due date.
    await task(page, 'Školení BOZP');
    await page.click('.drawer .task-head button:has-text("Pokračovat")');
    await page.fill('dialog[open] input[type=date]', '2030-02-01');
    await page.click('dialog[open] button.btn-primary');
    await page.waitForSelector('.drawer .task-head .status:has-text("Nový")');
    expect(await page.textContent('.drawer .task-head')).toContain('1. 2. 2030');
    await page.keyboard.press('Escape');
    // An admin reopens a verified task (verified tasks are hidden by default: switch them on).
    await page.check('label.toggle input');
    await task(page, 'Aktualizovat seznam kontaktů');
    await page.click('.drawer .task-head button:has-text("Znovu otevřít")');
    await page.waitForSelector('.drawer .task-head .status:has-text("Přiřazeno")');
    // An admin deletes a task after the confirmation.
    await page.click('.drawer .task-head button:has-text("Smazat")');
    await page.click('dialog[open] button:has-text("Smazat")');
    await page.waitForSelector('.drawer', { state: 'detached' });
    expect(await page.locator('[data-task]:has-text("Aktualizovat seznam kontaktů")').count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();

    // Eva: no "Smazat" on the task of Petr; "Smazat" on her own task.
    ({ page, errors } = await open('eva'));
    await task(page, 'Objednat toner');
    await page.waitForSelector('.drawer h2:has-text("Objednat toner")');
    await page.waitForSelector('.drawer .task-head button:has-text("Odložit")');
    expect(await page.locator('.drawer .task-head button:has-text("Smazat")').count()).toBe(0);
    await page.keyboard.press('Escape');
    await task(page, 'Inventura skladu');
    await page.waitForSelector('.drawer h2:has-text("Inventura skladu")');
    await page.waitForSelector('.drawer .task-head button:has-text("Smazat")');
    expect(errors).toEqual([]);
    await page.close();

    // Petr created "Nahlásit poruchu…" (done). After Věra verifies it, Petr cannot delete it.
    ({ page, errors } = await open('vera'));
    await task(page, 'Nahlásit poruchu klimatizace');
    await page.click('.drawer .task-head button:has-text("Zkontrolováno")');
    await page.waitForSelector('.drawer .task-head .status:has-text("Zkontrolováno")');
    // The URL keeps the open task: after the switch, Petr sees the same panel.
    await page.selectOption('.me select', 'u-petr');
    await page.waitForSelector('.drawer h2:has-text("Nahlásit poruchu klimatizace")');
    await page.waitForSelector('.drawer .task-head .status:has-text("Zkontrolováno")');
    expect(await page.locator('.drawer .task-head button:has-text("Smazat")').count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  }, 120_000);

  it('a new tag from the picker, a subtask move, and the panel state after a switch to another task', async () => {
    const { page, errors } = await open('eva');
    await task(page, 'Revize smlouvy');
    await page.click('.drawer button:has-text("Přidat štítek")');
    await page.fill('.drawer .picker input', 'Dodavatelé e2e');
    await page.press('.drawer .picker input', 'Enter');
    await page.waitForSelector('.drawer .tag:has-text("Dodavatelé e2e")');
    // Move the first subtask 1 place down.
    const first = (await page.textContent('.drawer .subtasks li >> nth=0'))!.trim();
    await page.click('.drawer .subtasks li >> nth=0 >> button[aria-label="Posunout dolů"]');
    await page.waitForFunction((t) => document.querySelectorAll('.drawer .subtasks li')[1]?.textContent?.includes(t), first.slice(0, 12));
    // Open the due editor, then switch to another task: the editor must not keep the date of the first task.
    await page.click('.drawer .task-head button.btn-link.small:near(:text("Termín"))');
    await page.waitForSelector('.drawer input[type=date]');
    await page.evaluate(() => {
      const card = document.querySelector<HTMLAnchorElement>('[data-task]:not(.task.overdue)');
      location.hash = card!.getAttribute('href')!;
    });
    await page.waitForFunction(() => !document.querySelector('.drawer input[type=date]'));
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('keyboard and state details: Esc in a field, double submit, search history, focus back, settings draft', async () => {
    const { page, errors } = await open('alena');
    await task(page, 'Objednat toner');
    await page.waitForSelector('.drawer h2:has-text("Objednat toner")');
    // Esc in a text field leaves the field and keeps the panel and the draft.
    await page.fill('.drawer textarea[placeholder^="Napsat komentář"]', 'Rozepsaný komentář');
    await page.focus('.drawer textarea[placeholder^="Napsat komentář"]');
    await page.keyboard.press('Escape');
    expect(await page.locator('.drawer').count()).toBe(1);
    expect(await page.inputValue('.drawer textarea[placeholder^="Napsat komentář"]')).toBe('Rozepsaný komentář');
    // 2 submits in the same tick write 1 comment (the busy guard reads a ref, not a stale state value).
    await page.evaluate(() => {
      const f = document.querySelector<HTMLFormElement>('.drawer textarea[placeholder^="Napsat komentář"]')!.form!;
      f.requestSubmit();
      f.requestSubmit();
    });
    await page.waitForSelector('.drawer .comments li:has-text("Rozepsaný komentář")');
    await page.waitForTimeout(500);
    expect(await page.locator('.drawer .comments li:has-text("Rozepsaný komentář")').count()).toBe(1);
    // Esc outside a field closes the panel, and the focus goes back to the card.
    await page.click('.drawer h2');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.drawer', { state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.closest('[data-task]')?.textContent?.includes('Objednat toner'));
    // The search replaces the history entry: no new entry for each character.
    const before = await page.evaluate(() => history.length);
    await page.keyboard.press('/');
    await page.keyboard.type('toner');
    expect(await page.evaluate(() => history.length)).toBe(before);
    // The settings form keeps an unsaved value when the data changes.
    await page.evaluate(() => (location.hash = '#/admin/settings'));
    await page.fill('label:has-text("dny předem") input', '7');
    await page.click('button[aria-label="Načíst změny"]');
    await page.waitForTimeout(300);
    expect(await page.inputValue('label:has-text("dny předem") input')).toBe('7');
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('verified tasks are hidden by default; the switch or the status filter shows them', async () => {
    const { page, errors } = await open('alena');
    const cards = () => page.locator('[data-task]').count();
    expect(await page.locator('.col-verified').count()).toBe(0);
    expect(await page.locator('[data-task]:has-text("Aktualizovat seznam kontaktů")').count()).toBe(0);
    const hidden = Number((await page.textContent('label.toggle'))!.match(/\((\d+)\)/)![1]);
    expect(hidden).toBe(2);
    const before = await cards();
    const sidebar = Number((await page.textContent('nav a[href="#/all"] .badge'))!.trim());
    expect(sidebar).toBe(before);
    await page.check('label.toggle input');
    await page.waitForSelector('.col-verified');
    expect(await cards()).toBe(before + 2);
    expect(page.url()).toContain('verified=1');
    // N counts only the verified tasks that match the other filters, in both states of the switch.
    await page.fill('input[type=search]', 'kontaktu');
    await page.waitForFunction(() => document.querySelectorAll('[data-task]').length === 1);
    expect(await page.textContent('label.toggle')).toContain('(1)');
    await page.uncheck('label.toggle input');
    await page.waitForFunction(() => document.querySelectorAll('[data-task]').length === 0);
    expect(await page.textContent('label.toggle')).toContain('(1)');
    await page.click('.filter-chips button:has-text("Zrušit filtry")');
    // The status filter "Zkontrolováno" alone shows only the verified tasks.
    await page.click('summary:has-text("Stav")');
    await page.check('.dd-menu label:has-text("Zkontrolováno") input');
    await page.waitForFunction(() => document.querySelectorAll('[data-task]').length === 2);
    expect(await page.locator('label.toggle').count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('a click outside the panel closes it; a card opens another task; unsaved text keeps the panel', async () => {
    const { page, errors } = await open('alena');
    await task(page, 'Objednat toner');
    await page.waitForSelector('.drawer h2:has-text("Objednat toner")');
    // A click on another card opens that task.
    await task(page, 'Inventura skladu');
    await page.waitForSelector('.drawer h2:has-text("Inventura skladu")');
    // A click on an empty place of the page closes the panel.
    await page.mouse.click(300, 860);
    await page.waitForSelector('.drawer', { state: 'detached' });
    // Unsaved text: the panel stays open and a message explains why.
    await task(page, 'Inventura skladu');
    await page.fill('.drawer textarea[placeholder^="Napsat komentář"]', 'Rozepsáno');
    await page.mouse.click(300, 860);
    await page.waitForSelector('.toast:has-text("neuložená změna")');
    expect(await page.locator('.drawer').count()).toBe(1);
    // The × still closes it.
    await page.click('.drawer-x');
    await page.waitForSelector('.drawer', { state: 'detached' });
    // A selection that starts in the panel and ends outside does not close it.
    await task(page, 'Objednat toner');
    const h = (await page.locator('.drawer h2').boundingBox())!;
    await page.mouse.move(h.x + 5, h.y + 5);
    await page.mouse.down();
    await page.mouse.move(300, 860);
    await page.mouse.up();
    expect(page.url()).toContain('task=');
    // A keyboard click on "Upravit" of the due date keeps the panel open (and no message).
    await page.focus('.drawer .task-head p.row button.btn-link');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.drawer input[type=date]');
    expect(page.url()).toContain('task=');
    // An editor that is open but not changed is not unsaved: a click outside closes the panel.
    await page.click('.drawer h2 button:has-text("Upravit")');
    await page.waitForSelector('.drawer .title-input');
    await page.mouse.click(300, 860);
    await page.waitForSelector('.drawer', { state: 'detached' });
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('unsaved text: a click on a menu link or on another card, or Esc, keeps the panel and the text', async () => {
    const { page, errors } = await open('alena');
    await task(page, 'Objednat toner');
    await page.waitForSelector('.drawer h2:has-text("Objednat toner")');
    const draft = '.drawer textarea[placeholder^="Napsat komentář"]';
    await page.fill(draft, 'Rozepsáno');
    const url = page.url();
    // A link in the menu does not navigate.
    await page.click('nav a:has-text("Moje úkoly")');
    await page.waitForSelector('.toast:has-text("neuložená změna")');
    await page.waitForTimeout(200);
    expect(page.url()).toBe(url);
    expect(await page.inputValue(draft)).toBe('Rozepsáno');
    // A click on another card does not change the task.
    await task(page, 'Inventura skladu');
    await page.waitForTimeout(200);
    expect(page.url()).toBe(url);
    expect(await page.textContent('.drawer h2')).toContain('Objednat toner');
    expect(await page.inputValue(draft)).toBe('Rozepsáno');
    // A keyboard click (Enter, detail 0) on a menu link does not navigate.
    await page.focus('nav a:has-text("Moje úkoly")');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    expect(page.url()).toBe(url);
    expect(await page.inputValue(draft)).toBe('Rozepsáno');
    // The panel starts below the app bar (ADR 0017): the bell and the open list are not covered.
    const box = await page.evaluate(() => ({ drawer: document.querySelector('.drawer')!.getBoundingClientRect().top, bar: document.querySelector('.appbar')!.getBoundingClientRect().bottom }));
    expect(box.drawer).toBeGreaterThanOrEqual(Math.floor(box.bar));
    // A link of another task in the notification list does not open that task.
    await page.click('.bell button');
    await page.waitForSelector('.notif-pop a.notif-item');
    const onTop = await page.evaluate(() => {
      const r = document.querySelector('.notif-pop')!.getBoundingClientRect();
      return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.notif-pop');
    });
    expect(onTop).toBe(true);
    const cur = new URL(page.url()).hash.match(/task=([^&]+)/)![1];
    const sent = await page.evaluate((cur) => {
      const a = [...document.querySelectorAll<HTMLAnchorElement>('.notif-pop a.notif-item')].find((x) => !x.getAttribute('href')!.includes(cur));
      a?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      return !!a;
    }, cur);
    expect(sent).toBe(true);
    await page.waitForTimeout(200);
    expect(page.url()).toBe(url);
    expect(await page.textContent('.drawer h2')).toContain('Objednat toner');
    expect(await page.inputValue(draft)).toBe('Rozepsáno');
    if (await page.locator('.notif-pop').count()) await page.click('.bell button');
    // Esc in the field leaves the field. A second Esc does not close the panel.
    await page.focus(draft);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    expect(page.url()).toBe(url);
    expect(await page.inputValue(draft)).toBe('Rozepsáno');
    // Controls that do not leave the task still work: the refresh and the language switch.
    // The panel and the text stay.
    const press = (sel: string) => page.click(sel);
    await press('header button[aria-label="Načíst změny"]');
    await press('header button:has-text("English")');
    await page.waitForSelector('nav a:has-text("My tasks")');
    expect(page.url()).toBe(url);
    expect(await page.inputValue('.drawer textarea')).toBe('Rozepsáno');
    await press('header button:has-text("Česky")');
    await page.waitForSelector('nav a:has-text("Moje úkoly")');
    expect(await page.inputValue(draft)).toBe('Rozepsáno');
    // The N key (new task) does not open the dialog.
    await page.click('.drawer h2');
    await page.keyboard.press('n');
    await page.waitForTimeout(200);
    expect(await page.locator('dialog[open]').count()).toBe(0);
    // Without unsaved text, a card opens the other task again.
    await page.fill(draft, '');
    await task(page, 'Inventura skladu');
    await page.waitForSelector('.drawer h2:has-text("Inventura skladu")');
    // Without unsaved text, a link in the notification list opens its task and marks it as read.
    // (The click on the bell is a click outside the panel: it also closes the panel.)
    await page.click('.bell button');
    await page.waitForSelector('.notif-pop a.notif-item');
    const opened = await page.evaluate(() => {
      const a = document.querySelector<HTMLAnchorElement>('.notif-pop li.unread a.notif-item');
      if (!a) return null;
      const target = a.getAttribute('href')!.match(/task=([^&]+)/)![1];
      a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      return target;
    });
    expect(opened).not.toBeNull();
    await page.waitForFunction((id) => location.hash.includes(`task=${id}`), opened);
    await page.waitForSelector('.notif-pop', { state: 'detached' });
    await page.click('.bell button');
    await page.waitForSelector('.notif-pop a.notif-item');
    expect(await page.locator(`.notif-pop li.unread a.notif-item[href*="task=${opened}"]`).count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('2 fast clicks on a status button or on the bin of a subtask write 1 op', async () => {
    const { page, errors } = await open('alena');
    const historyCount = async () => Number(await page.textContent('#tab-h .count'));
    // 2 clicks in the same tick on "Zkontrolováno": 1 VerifyTask only.
    await task(page, 'Nahlásit poruchu klimatizace');
    await page.waitForSelector('.drawer h2:has-text("Nahlásit poruchu klimatizace")');
    const before = await historyCount();
    await page.evaluate(() => {
      const b = [...document.querySelectorAll<HTMLButtonElement>('.drawer .task-head button')].find((x) => x.textContent?.trim() === 'Zkontrolováno')!;
      b.click();
      b.click();
    });
    await page.waitForSelector('.drawer .task-head .status:has-text("Zkontrolováno")');
    await page.waitForTimeout(500);
    expect(await historyCount()).toBe(before + 1);
    // A real double click on "Znovu otevřít": 1 ReopenTask, and the second click does not hit
    // the new status button at the same place.
    await page.dblclick('.drawer .task-head button:has-text("Znovu otevřít")');
    await page.waitForSelector('.drawer .task-head .status:has-text("Přiřazeno")');
    await page.waitForTimeout(500);
    expect(await historyCount()).toBe(before + 2);
    // A double click on the bin of the first subtask removes 1 subtask.
    await page.click('.drawer-x');
    await task(page, 'Inventura skladu');
    await page.waitForSelector('.drawer h2:has-text("Inventura skladu")');
    expect(await page.locator('.drawer .subtasks li').count()).toBe(3);
    await page.dblclick('.drawer .subtasks li >> nth=0 >> button[aria-label="Odebrat podúkol"]');
    await page.waitForFunction(() => document.querySelectorAll('.drawer .subtasks li').length < 3);
    await page.waitForTimeout(500);
    expect(await page.locator('.drawer .subtasks li').count()).toBe(2);
    // 2 clicks in the same tick on the bin: 1 op, and 1 subtask less.
    const before2 = await historyCount();
    await page.evaluate(() => {
      const b = document.querySelector<HTMLButtonElement>('.drawer .subtasks li button[aria-label="Odebrat podúkol"]')!;
      b.click();
      b.click();
    });
    await page.waitForFunction(() => document.querySelectorAll('.drawer .subtasks li').length < 2);
    await page.waitForTimeout(500);
    expect(await page.locator('.drawer .subtasks li').count()).toBe(1);
    expect(await historyCount()).toBe(before2 + 1);
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('the information bar shows the version, the author and the license', async () => {
    const { page, errors } = await open('eva');
    expect(await page.textContent('footer.footer')).toMatch(/Úkoly \d+\.\d+\.\d+ \(([0-9a-f]{7,}(-dirty)?|unknown)\)/);
    expect(await page.textContent('footer.footer')).toContain('© 2026 Lukáš Czerner');
    await page.click('footer.footer button:has-text("Licence MIT")');
    await page.waitForSelector('dialog[open] pre.license:has-text("MIT License")');
    // The dialog is not in the bar, so it has the normal font size of the dialogs.
    expect(await page.locator('footer.footer dialog').count()).toBe(0);
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    expect(errors).toEqual([]);
    await page.close();
  });

  it('the information bar is on the start screen, and at 360 px it has 1 line and covers no content', async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
    await page.goto(`file://${DIST}`);
    await page.waitForSelector('.gate h1');
    expect(await page.textContent('footer.footer')).toContain('Licence MIT');
    // No scrollbar on the short start screen.
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight <= window.innerHeight + 1)).toBe(true);
    await page.goto(`file://${DIST}?demo=eva#/all`);
    await page.waitForSelector('.board');
    const r = await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
      const bar = document.querySelector('footer.footer')!.getBoundingClientRect();
      const last = document.querySelector('.layout')!.getBoundingClientRect();
      return { barH: bar.height, barTop: bar.top, end: last.bottom };
    });
    expect(r.barH).toBeLessThan(30);
    expect(r.end).toBeLessThanOrEqual(r.barTop + 1);
    await page.close();
  }, 60_000);

  it('the start screen changes to English and back, and keeps the choice after a reload', async () => {
    const page = await browser.newPage();
    await page.goto(`file://${DIST}`);
    await page.waitForSelector('.gate h1:has-text("Vyberte sdílenou složku Úkoly")');
    await page.click('.gate-top button:has-text("English")');
    await page.waitForSelector('.gate h1:has-text("Select the shared Úkoly folder")');
    expect(await page.textContent('footer.footer')).toContain('MIT License');
    await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 });
    await page.reload();
    await page.waitForSelector('.gate h1:has-text("Select the shared Úkoly folder")');
    await page.click('.gate-top button:has-text("Česky")');
    await page.waitForSelector('.gate h1:has-text("Vyberte sdílenou složku Úkoly")');
    await page.waitForFunction(() => document.documentElement.lang === 'cs', null, { timeout: 5000 });
    await page.close();
  }, 60_000);

  it('the app changes to English and back, and shows the guides with a Czech-only note', async () => {
    const { page, errors } = await open('alena');
    await page.click('header.top button:has-text("English")');
    await page.waitForSelector('nav.side a:has-text("All tasks")');
    expect(await page.getAttribute('html', 'lang')).toBe('en');
    await page.waitForSelector('.start-banner:has-text("2 tasks wait for verification")');
    await task(page, 'Objednat toner');
    await page.waitForSelector('.drawer textarea[placeholder^="Write a comment"]');
    await page.click('#tab-h');
    await page.waitForFunction(() => document.querySelector('.history')?.textContent?.includes('Task created'));
    expect(await page.textContent('footer.footer')).toContain('MIT License');
    await page.evaluate(() => (location.hash = '#/help'));
    await page.waitForSelector('main p.muted:has-text("The guides are available in Czech only.")');
    expect(await page.getAttribute('.doc-body', 'lang')).toBe('cs');
    // The choice stays after a reload; "Česky" changes back.
    await page.reload();
    await page.waitForSelector('nav.side a:has-text("All tasks")');
    await page.click('header.top button:has-text("Česky")');
    await page.waitForSelector('nav.side a:has-text("Všechny úkoly")');
    expect(await page.getAttribute('html', 'lang')).toBe('cs');
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('notifications: the bell count, the page title, the start banner, mark as read, open a task', async () => {
    const { page, errors } = await open('vera');
    await page.waitForSelector('.bell-n');
    const n = Number(await page.textContent('.bell-n'));
    expect(n).toBeGreaterThan(2);
    expect(await page.title()).toBe(`(${n}) Úkoly`);
    expect(await page.textContent('.start-banner')).toContain('2 úkoly čekají na kontrolu');
    // The view "Ke kontrole" has a dot: a task of the view has an unread notification.
    expect(await page.locator('nav a[href="#/review"] .dot').count()).toBe(1);
    await page.click('.bell button');
    await page.waitForSelector('#notif-list li.unread');
    // A click on 1 notification opens its task and marks it as read.
    const first = page.locator('#notif-list li.unread a').first();
    const title = (await first.locator('.notif-title').textContent())!;
    await first.click();
    await page.waitForSelector(`.drawer h2:has-text("${title}")`);
    await page.waitForFunction((x) => document.querySelector('.bell-n')?.textContent === String(x), n - 1);
    await page.waitForFunction((x) => document.title === `(${x}) Úkoly`, n - 1);
    // "Označit vše jako přečtené" marks all as read; Esc closes the list and the focus goes back to the bell.
    await page.click('.bell button');
    await page.click('#notif-list button:has-text("Označit vše jako přečtené")');
    await page.waitForSelector('.bell-n', { state: 'detached' });
    await page.waitForFunction(() => document.title === 'Úkoly');
    expect(await page.locator('#notif-list li.unread').count()).toBe(0);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#notif-list', { state: 'detached' });
    expect(await page.evaluate(() => document.activeElement?.closest('.bell') !== null)).toBe(true);
    // Esc right after the click that opens the list also closes it (the listeners are in a layout effect).
    await page.click('.bell button');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#notif-list', { state: 'detached', timeout: 2000 });
    // The banner closes with its ×.
    await page.click('.start-banner button');
    await page.waitForSelector('.start-banner', { state: 'detached' });
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('a revert of an old AddAssignee on a verified task lists the changed fields and warns about the status and the lost data', async () => {
    const { page, errors } = await open('alena');
    await page.keyboard.press('n');
    await page.fill('dialog input[type=text]', 'Revert e2e');
    await page.click('dialog button:has-text("Vytvořit")');
    await page.waitForSelector('.drawer h2:has-text("Revert e2e")');
    await page.click('.drawer button:has-text("Přidat řešitele")');
    await page.fill('.drawer .picker input', 'Eva');
    await page.press('.drawer .picker input', 'Enter');
    await page.waitForSelector('.drawer .person:has-text("Eva Nová")');
    // "Hotovo" and "Zkontrolováno" can open a confirmation dialog.
    for (const [button, status] of [['Hotovo', 'Hotovo'], ['Zkontrolováno', 'Zkontrolováno']]) {
      await page.click(`.drawer .task-head button:has-text("${button}")`);
      const done = `.drawer .task-head .status:has-text("${status}")`;
      await page.waitForSelector(`dialog[open] button.btn-primary, ${done}`);
      if (await page.locator('dialog[open] button.btn-primary').count()) await page.click('dialog[open] button.btn-primary');
      await page.waitForSelector(done);
    }
    await page.click('#tab-h');
    const add = page.locator('.history > li').filter({ has: page.locator('button.btn-link', { hasText: /^Přidání řešitele$/ }) });
    await add.locator('button:has-text("Vrátit")').click();
    await page.waitForSelector('dialog[open] .revert-danger');
    const warn = (await page.textContent('dialog[open] .revert-danger'))!;
    expect(warn).toContain('Pozor: vrácení změní stav úkolu „Revert e2e“: Zkontrolováno → Nový.');
    expect(warn).toContain('Pozor: vrácení smaže u úkolu „Revert e2e“ tyto údaje: dokončeno, dokončil(a), zkontrolováno, zkontroloval(a).');
    expect(warn).toContain('Vracená změna mění řešitele.');
    // The table lists each changed field: the value now and the value after the revert.
    const rows = await page.locator('dialog[open] table.revert-changes tbody tr').allTextContents();
    expect(rows.some((r) => r.includes('stav') && r.includes('Zkontrolováno') && r.includes('Nový'))).toBe(true);
    expect(rows.some((r) => r.includes('dokončil(a)') && r.includes('Alena') && r.endsWith('—'))).toBe(true);
    await page.click('dialog[open] button:has-text("Zrušit")');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    expect(await page.textContent('.drawer .task-head .status')).toContain('Zkontrolováno');
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('history and audit: Czech details, revert with its result, filters; no revert for a non-admin', async () => {
    const { page, errors } = await open('alena');
    await task(page, 'Objednat toner');
    await page.click('.drawer h2 button:has-text("Upravit")');
    await page.fill('.drawer .title-input', 'Objednat toner (opraveno)');
    await page.press('.drawer .title-input', 'Enter');
    await page.waitForSelector('.drawer h2:has-text("Objednat toner (opraveno)")');
    // The history shows the change in Czech: field, old value, new value.
    await page.click('#tab-h');
    const first = page.locator('.history > li').first();
    expect(await first.textContent()).toContain('Úprava úkolu');
    expect(await first.textContent()).toContain('Název: Objednat toner do tiskárny ve 2. patře → Objednat toner (opraveno)');
    // The detail has the table "Co / Pole / Před / Po".
    await first.locator('button.btn-link').click();
    await page.waitForSelector('.history .change-detail table.diff td.after:has-text("Objednat toner (opraveno)")');
    // Revert: nobody changed the field since, so no warning; the title is the old one again.
    await first.locator('button:has-text("Vrátit")').click();
    await page.waitForSelector('dialog[open]:has-text("Od té doby nikdo tato pole nezměnil.")');
    await page.click('dialog[open] button.btn-danger');
    await page.waitForSelector('.drawer h2:has-text("Objednat toner do tiskárny ve 2. patře")');
    await page.waitForFunction(() => document.querySelector('.history > li')?.textContent?.includes('Vrácení změny'));

    // The audit: the newest change first, with Czech text; the filters change the list.
    await page.evaluate(() => (location.hash = '#/admin/audit'));
    await page.waitForSelector('table.audit');
    const row = page.locator('table.audit tbody tr').first();
    expect(await row.textContent()).toContain('Vrácení změny');
    expect(await row.textContent()).toContain('Alena Adminová');
    const total = await page.locator('table.audit tbody tr').count();
    await page.selectOption('select[aria-label="Autor"]', { label: 'Věra Malá' });
    await page.waitForFunction((n) => document.querySelectorAll('table.audit tbody tr').length < n, total);
    for (const r of await page.locator('table.audit tbody tr td:nth-child(2)').allTextContents()) expect(r).toBe('Věra Malá');
    await page.selectOption('select[aria-label="Autor"]', '');
    await page.selectOption('select[aria-label="Stav"]', 'rejected');
    await page.waitForSelector('text=Žádné změny neodpovídají filtru.');
    await page.selectOption('select[aria-label="Stav"]', '');
    // The date filter: a range in the future is empty; "Do" today includes the change from a moment ago.
    await page.fill('label:has-text("Od") input[type=date]', '2099-01-01');
    await page.waitForSelector('text=Žádné změny neodpovídají filtru.');
    await page.fill('label:has-text("Od") input[type=date]', '');
    const today = await page.evaluate(() => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date()));
    await page.fill('label:has-text("Do") input[type=date]', today);
    await page.waitForSelector('table.audit tbody tr:first-child:has-text("Vrácení změny")');
    await page.fill('label:has-text("Do") input[type=date]', '2000-01-01');
    await page.waitForSelector('text=Žádné změny neodpovídají filtru.');
    await page.fill('label:has-text("Do") input[type=date]', '');
    // "jen tento úkol" filters by task; the chip removes the filter.
    await page.locator('table.audit tbody tr').first().locator('a:has-text("jen tento úkol")').click();
    await page.waitForSelector('.filter-chips:has-text("Úkol: Objednat toner do tiskárny ve 2. patře")');
    expect(await page.locator('table.audit tbody tr').count()).toBeGreaterThanOrEqual(3);
    await page.click('.filter-chips button[aria-label="Zrušit filtr úkolu"]');
    await page.waitForSelector('.filter-chips', { state: 'detached' });
    expect(errors).toEqual([]);
    await page.close();

    // A non-admin sees the history, but no revert button.
    const eva = await open('eva');
    await task(eva.page, 'Objednat toner');
    await eva.page.click('#tab-h');
    await eva.page.waitForSelector('.history > li');
    expect(await eva.page.locator('.history button:has-text("Vrátit")').count()).toBe(0);
    expect(eva.errors).toEqual([]);
    await eva.page.close();
  }, 90_000);

  it('keyboard: the skip link, and the focus goes back to the opener after a dialog closes', async () => {
    const { page, errors } = await open('alena');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Přejít na obsah');
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('main');
    // The license dialog: Esc closes it, and the focus is on its button again.
    await page.focus('footer.footer button');
    await page.keyboard.press('Enter');
    await page.waitForSelector('dialog[open]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.closest('footer') !== null && document.activeElement?.tagName === 'BUTTON');
    // A status dialog removes its opener (the button "Hotovo"): the focus goes to the task panel.
    await task(page, 'Uspořádat poradu týmu');
    await page.waitForSelector('.drawer h2:has-text("Uspořádat poradu týmu")');
    await page.focus('.drawer .task-head .row button:has-text("Hotovo")');
    await page.keyboard.press('Enter');
    await page.waitForSelector('dialog[open]');
    await page.focus('dialog[open] button.btn-primary');
    await page.keyboard.press('Enter');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    await page.waitForSelector('.drawer .status-done');
    await page.waitForFunction(() => document.activeElement?.closest('.drawer') !== null);
    expect(errors).toEqual([]);
    await page.close();
  });

  it('help: ? opens the user guide, the table of contents scrolls, the admin guide is for admins only', async () => {
    const { page, errors } = await open('eva');
    await page.keyboard.press('?');
    await page.waitForSelector('.doc-body h1:has-text("Uživatelská příručka")');
    expect(page.url()).toContain('#/help');
    // A non-admin has no admin guide: no link, and the route shows the refusal.
    expect(await page.locator('nav a[href="#/help/admin"]').count()).toBe(0);
    expect(await page.locator('.help-switch').count()).toBe(0);
    await page.click('.doc-toc a:has-text("Stavy úkolu")');
    await page.waitForFunction(() => location.hash.includes('s=stavy-ukolu'));
    await page.waitForFunction(() => {
      const h = document.querySelector('[data-section="stavy-ukolu"]')!.getBoundingClientRect();
      return h.top >= 0 && h.top < 200;
    });
    await page.evaluate(() => (location.hash = '#/help/admin'));
    await page.waitForSelector('text=Tuto stránku může otevřít jen správce.');
    expect(errors).toEqual([]);
    await page.close();

    const admin = await open('alena');
    await admin.page.click('nav a[href="#/help/admin"]');
    await admin.page.waitForSelector('.doc-body h1:has-text("Příručka správce")');
    // A local link in the admin guide opens the user guide.
    await admin.page.click('.doc-body a[href="#/help"]');
    await admin.page.waitForSelector('.doc-body h1:has-text("Uživatelská příručka")');
    expect(admin.errors).toEqual([]);
    await admin.page.close();

    // The start screen: the help opens in a dialog.
    const start = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await start.goto(`file://${DIST}`);
    await start.waitForSelector('.gate h1');
    await start.click('footer button:has-text("Nápověda")');
    await start.waitForSelector('dialog[open] .doc-body h1:has-text("Uživatelská příručka")');
    await start.close();
  }, 60_000);

  it('an admin revokes a key: confirmation, "odvolán", an audit entry; no button for the own key or the root key', async () => {
    const { page, errors } = await open('alena', '#/admin/users');
    await page.waitForSelector('table');
    const row = (name: string) => page.locator('tr', { hasText: name });
    expect(await row('Alena Adminová').locator('button:has-text("Odvolat klíč")').count()).toBe(0);
    await row('Petr Dvořák').locator('button:has-text("Odvolat klíč")').click();
    await page.waitForSelector('dialog[open]:has-text("Odvolání nejde vrátit.")');
    await page.click('dialog[open] button.btn-danger');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    await row('Petr Dvořák').locator('text=odvolán').waitFor();
    expect(await row('Petr Dvořák').locator('button:has-text("Odvolat klíč")').count()).toBe(0);
    await page.evaluate(() => (location.hash = '#/admin/audit'));
    await page.waitForSelector('table.audit tbody tr:first-child:has-text("Odvolání klíče")');
    // The cutoff keeps the earlier changes of Petr valid: none of them is rejected (a cutoff of 0 would reject all).
    await page.selectOption('select[aria-label="Autor"]', { label: 'Petr Dvořák' });
    await page.waitForFunction(() => [...document.querySelectorAll('table.audit tbody tr td:nth-child(2)')].every((td) => td.textContent === 'Petr Dvořák'));
    expect(await page.locator('table.audit tbody tr').count()).toBeGreaterThan(0);
    await page.selectOption('select[aria-label="Stav"]', 'rejected');
    await page.waitForSelector('text=Žádné změny neodpovídají filtru.');
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('a user with a revoked key or a removed user sees a notice with the reason; reading still works', async () => {
    const { page, errors } = await open('alena', '#/admin/users');
    await page.waitForSelector('table');
    const row = (name: string) => page.locator('tr', { hasText: name });
    expect(await page.locator('.access-banner').count()).toBe(0);
    await row('Petr Dvořák').locator('button:has-text("Odvolat klíč")').click();
    await page.click('dialog[open] button.btn-danger');
    await row('Petr Dvořák').locator('text=odvolán').waitFor();
    await row('Eva Nová').locator('button:has-text("Odebrat uživatele")').click();
    await page.click('dialog[open] button:has-text("Jen odebrat přístup")');
    await row('Eva Nová').locator('text=odebrán').waitFor();
    // The other users read the folder again (a new scan) after the switch.
    const as = async (name: string) => {
      await page.selectOption('.me select', { label: name });
      await page.evaluate(() => (location.hash = '#/all'));
      await page.waitForSelector('main .page h1');
    };
    await as('Petr Dvořák');
    await page.waitForSelector('.access-banner[role="alert"]:has-text("Váš klíč byl odvolán")');
    expect(await page.locator('.access-banner').textContent()).toContain('„Jsem nový uživatel / mám nový počítač“');
    expect(await page.locator('[data-task]').count()).toBeGreaterThan(0);
    await as('Eva Nová');
    await page.waitForSelector('.access-banner[role="alert"]:has-text("Správce vás odebral z aplikace")');
    await as('Věra Malá');
    await page.waitForSelector('[data-task]');
    expect(await page.locator('.access-banner').count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('large lists: a board column and the table show the first page and "Zobrazit další"', async () => {
    const { page, errors } = await open('large');
    // The column with the most tasks: its header count is above the first page (100).
    const col = page.locator('.column').filter({ has: page.locator('button.show-more') }).first();
    await col.waitFor();
    const total = Number(await col.locator('.column-head .num').textContent());
    expect(total).toBeGreaterThan(100);
    expect(await col.locator('[data-task]').count()).toBe(100);
    await col.locator('button.show-more').focus();
    await page.keyboard.press('Enter');
    // The focus goes to the first new card (card 101).
    await page.waitForFunction(() => {
      const el = document.activeElement;
      const col = el?.closest('.column');
      return !!col && [...col.querySelectorAll('[data-task]')].indexOf(el as Element) === 100;
    });
    await page.waitForFunction((n) => [...document.querySelectorAll('.column')].some((c) => c.querySelectorAll('[data-task]').length === n), Math.min(200, total));
    await page.evaluate(() => (location.hash = '#/all?view=table&verified=1'));
    await page.waitForSelector('table.tasks');
    expect(await page.locator('table.tasks tbody tr').count()).toBe(200);
    await page.click('.table-box button.show-more');
    await page.waitForFunction(() => document.querySelectorAll('table.tasks tbody tr').length > 200);
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it('an admin purges an attachment file: reason, "odstraněno", an audit entry; no purge for a user', async () => {
    const upload = async (page: Page) => {
      await task(page, 'Objednat toner');
      await page.setInputFiles('.drawer input[type=file]', { name: 'omylem.txt', mimeType: 'text/plain', buffer: Buffer.from('citlivé') });
      await page.waitForSelector('.drawer .files li:has-text("omylem.txt") button:has-text("Stáhnout")');
    };
    const eva = await open('eva');
    await upload(eva.page);
    expect(await eva.page.locator('.drawer button:has-text("Trvale odstranit soubor")').count()).toBe(0);
    await eva.page.close();

    const { page, errors } = await open('alena');
    await upload(page);
    await page.click('.drawer .files li:has-text("omylem.txt") button:has-text("Trvale odstranit soubor")');
    await page.waitForSelector('dialog[open]:has-text("Odstranění nejde vrátit.")');
    // The reason is required.
    expect(await page.locator('dialog[open] button.btn-danger').isDisabled()).toBe(true);
    await page.fill('dialog[open] input[type=text]', 'Přiloženo omylem');
    await page.click('dialog[open] button.btn-danger');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    await page.waitForSelector('.drawer .files li:has-text("omylem.txt"):has-text("odstraněno")');
    expect(await page.locator('.drawer .files li:has-text("omylem.txt") button:has-text("Stáhnout")').count()).toBe(0);
    // The same content cannot come back: the upload is refused before any write.
    const before = await page.locator('.drawer .files li').count();
    await page.setInputFiles('.drawer input[type=file]', { name: 'znovu.txt', mimeType: 'text/plain', buffer: Buffer.from('citlivé') });
    await page.waitForSelector('.toast-error:has-text("Znovu ho přiložit nejde")');
    expect(await page.locator('.drawer .files li').count()).toBe(before);
    await page.evaluate(() => (location.hash = '#/admin/audit'));
    await page.waitForSelector('table.audit tbody tr:first-child:has-text("Trvalé odstranění souboru")');
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);
});
