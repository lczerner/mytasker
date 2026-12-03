// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// The app shell: header, sidebar, routes, the task panel, messages and keyboard shortcuts.
import { AuthError, SupersededError, type AuditStatus, type Engine, type Storage } from 'oplog-core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { DATA } from '../domain/constants';
import { buildSearchIndex } from '../domain/search';
import { ownAccess, rolesOf, settingsOf, userIsAdmin, userIsVerifier } from '../domain/state';
import { buildTaskViews, dueState } from '../domain/view';
import { AdminPage } from './admin';
import { HelpPage } from './Help';
import { Ctx, focusTask, href, parseRoute, useApp, type AppCtx, type Me, type Model, type Toast, type UserInfo } from './ctx';
import { NewTaskDialog } from './dialogs';
import { Icon } from './Icon';
import { ErrorBoundary } from './ErrorBoundary';
import { Footer } from './Footer';
import { Bell, StartBanner, useNotifications, type UserData } from './Notifications';
import { collator, fmtRelative, quote, t, type Key } from './i18n';
import { writeResult } from './write-result';
import { LangButton, useLang } from './lang';
import { baseTasks, TaskList, type ListKind } from './TaskList';
import { TaskPanel } from './TaskPanel';

const FILTER_KEY = 'mytasker.lastQuery';


function buildModel(engine: Engine): Model {
  const views = buildTaskViews(engine.state);
  const users = new Map<string, UserInfo>();
  for (const u of Object.values(rolesOf(engine.state).user ?? {}))
    users.set(u.id, { id: u.id, name: String(u.displayName ?? u.id), role: u.role === 'admin' ? 'admin' : 'user', verifier: u.verifier === true, status: u.status === 'active' ? 'active' : 'removed', root: u.root === true });
  const tags = Object.values(engine.state.scopes[DATA]?.tag ?? {})
    .filter((x) => x.status === 'active')
    .map((x) => ({ id: x.id, name: String(x.name) }))
    .sort((a, b) => collator.compare(a.name, b.name));
  return { views, search: buildSearchIndex(views.values()), users, tags, settings: settingsOf(engine.state) };
}

export interface AppProps {
  engine: Engine;
  storage: Storage;
  me: Me;
  demo: boolean;
  /** Called after each change of the known ops (to save the encrypted cache). */
  onChange?: () => void;
  /**
   * Saves the encrypted cache at once (not debounced). `withKnownTrustRoot`: also store the known
   * trust root of the folder (after a confirmation of the trust root in this session).
   */
  saveCache?: (withKnownTrustRoot: boolean) => Promise<void>;
  onLock(): void;
  /** Small per-user data (read state of notifications). Real folder: encrypted. Demo: in memory. */
  userData: UserData;
  /** Demo only: switch the demo user. */
  demoUsers?: { id: string; name: string }[];
  onDemoUser?: (id: string) => void;
}

/**
 * Controls outside the task panel that leave the task: links in the app, task cards, and the
 * controls with `data-leaves-task` (they open another task later, for example "+ Nový úkol").
 */
const LEAVES_TASK = 'a[href^="#/"], [data-task], [data-leaves-task]';
/** Controls that do something themselves (for example lock, language, refresh). */
const CONTROL = 'button, input, select, textarea, label, summary, a[href], [role=button]';

/** Unsaved = a text field of the task panel differs from its original value (data-orig). */
function hasUnsavedText(drawer: Element | null): boolean {
  if (!drawer) return false;
  return [...drawer.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea, input[type=text], input[type=url]')].some(
    (f) => !f.closest('.picker') && f.value.trim() !== (f.dataset.orig ?? '').trim(),
  );
}

export function App(props: AppProps) {
  const { engine, storage, me, demo } = props;
  const { lang } = useLang();
  const [version, setVersion] = useState(0);
  const [hash, setHash] = useState(location.hash);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [newTask, setNewTask] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [updated, setUpdated] = useState(Date.now());
  const search = useRef<HTMLInputElement>(null);
  const model = useMemo(() => buildModel(engine), [version]);
  const route = parseRoute(hash);

  const bump = useCallback(() => {
    setVersion((x) => x + 1);
    setUpdated(Date.now());
    setNow(Date.now());
    props.onChange?.();
  }, []);

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    // The same message does not stack.
    setToasts((l) => [...l.filter((x) => x.text !== text).slice(-3), { id, kind, text }]);
    setTimeout(() => setToasts((l) => l.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 3500);
  }, []);

  const refresh = useCallback(async (mode: 'quick' | 'full' = 'full') => {
    try {
      if (await engine.scan(mode)) bump();
      else setUpdated(Date.now());
    } catch (e) {
      toast(t('msg.error', { reason: (e as Error).message }), 'error');
    }
  }, []);

  // Route from the hash. The filters of the last list view are remembered locally (not secret, ADR 0006).
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener('hashchange', on);
    if (!location.hash) {
      let last = '';
      try {
        last = localStorage.getItem(FILTER_KEY) ?? '';
      } catch {
        /* storage blocked */
      }
      location.hash = last.startsWith('#/') ? last : '#/all';
    }
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    if (['all', 'mine', 'review', 'created'].includes(route.path[0])) {
      const { task: _task, ...rest } = route.query;
      try {
        localStorage.setItem(FILTER_KEY, href(route.path, rest));
      } catch {
        /* storage blocked */
      }
    }
  }, [hash]);

  // FileSystemObserver (if the browser has it): a change in the shared folder starts a full scan
  // after a short pause, so many new files give 1 scan. Polling below stays on as the fallback.
  useEffect(() => {
    const FSO = (window as unknown as { FileSystemObserver?: new (cb: () => void) => { observe(h: FileSystemHandle, o: { recursive: boolean }): Promise<void>; disconnect(): void } }).FileSystemObserver;
    const root = (storage as { root?: FileSystemHandle }).root;
    if (!FSO || !root || root.kind !== 'directory') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const obs = new FSO(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh('full'), 1500);
    });
    obs.observe(root, { recursive: true }).catch(() => undefined);
    return () => {
      clearTimeout(timer);
      obs.disconnect();
    };
  }, []);

  // Polling (FileSystemObserver is optional; polling is the fallback and stays on).
  useEffect(() => {
    const ms = Math.max(5, model.settings.pollSeconds) * 1000;
    let n = 0;
    const id = setInterval(() => {
      setNow(Date.now());
      void refresh(++n % 8 === 0 ? 'full' : 'quick');
    }, ms);
    return () => clearInterval(id);
  }, [model.settings.pollSeconds]);

  const isAdmin = userIsAdmin(engine.state, me.userId);
  const isVerifier = userIsVerifier(engine.state, me.userId) || isAdmin;

  const ctx: AppCtx = {
    ...model,
    engine,
    storage,
    me,
    version,
    lang,
    now,
    isAdmin,
    isVerifier,
    demo,
    route,
    nav: (h) => {
      location.hash = h;
    },
    setQuery: (patch) => {
      // Read the current hash (not the route of the last render): another handler can have changed it.
      const cur = parseRoute(location.hash);
      const q: Record<string, string | undefined> = { ...cur.query, ...patch };
      for (const k of Object.keys(q)) if (q[k] === undefined || q[k] === '') delete q[k];
      location.hash = href(cur.path, q as Record<string, string>);
    },
    check: (type, payload, scope = DATA) => engine.check(me.keyId, scope, type, payload).status,
    act: async (type, payload, scope = DATA): Promise<AuditStatus> => {
      try {
        const env = await engine.write(me.signer, scope, type, payload, { allowSuperseded: true });
        const r = writeResult(engine.audit, env.opId, env.authorKeyId);
        bump();
        if (r.status === 'rejected') console.warn(type, 'not applied after the write:', r.entry?.reason ?? 'no audit entry');
        if (r.toast) toast(t(r.toast.key), r.toast.kind);
        return r.status;
      } catch (e) {
        // The reasons of the engine are English and technical: show a general Czech text (details in the console).
        console.warn(type, (e as Error).message);
        if (e instanceof AuthError || e instanceof SupersededError) toast(t('msg.rejected'), 'error');
        else toast(t('msg.writeFailed', { reason: (e as Error).message }), 'error');
        // Render again, so that controlled inputs (for example a checkbox) show the real state.
        setVersion((x) => x + 1);
        return 'rejected';
      }
    },
    refresh,
    acknowledgeTrustRoot: async (expectedHash) => {
      try {
        await engine.acknowledgeTrustRoot(expectedHash);
      } catch (e) {
        bump(); // the trust root changed again: show the new fingerprints
        throw e;
      }
      bump();
      // Save at once: the cache and the known trust root of the folder hold the confirmed trust root.
      await props.saveCache?.(true).catch((e) => console.warn(e));
    },
    toast,
    userName: (id) => (id ? (model.users.get(id)?.name ?? t('common.unknownUser')) : t('common.none')),
    lock: props.onLock,
  };

  // A click outside the task panel closes it (owner request). Exceptions: a click on another task
  // (it opens that task), a click in a dialog or a message, a selection that started in the panel.
  // If the panel has unsaved text, the panel stays open. A click that leaves the task (a link, another
  // task) does nothing, and the app shows a message. Other controls (lock, language, refresh) work.
  useEffect(() => {
    let downInside = false;
    const down = (e: PointerEvent) => {
      downInside = !!(e.target as Element | null)?.closest?.('.drawer');
    };
    const click = (e: MouseEvent) => {
      const startedInside = downInside;
      downInside = false;
      const el = e.target as Element | null;
      const drawer = document.querySelector('.drawer');
      if (!drawer || !el?.closest || !el.isConnected || el.closest('.drawer, dialog, .toasts')) return;
      if (!parseRoute(location.hash).query.task) return;
      const unsaved = hasUnsavedText(drawer);
      // Unsaved text: stop each click that leaves the task. This applies also to a keyboard click
      // (detail 0) and to a link in the notification list.
      if (unsaved && el.closest(LEAVES_TASK)) {
        // Capture phase on the document: this stops the link and the handlers of the clicked control.
        e.preventDefault();
        e.stopPropagation();
        return toast(t('task.unsaved'), 'info');
      }
      // Keyboard clicks (Enter, Space) have detail 0: keyboard users close the panel with Esc.
      if (e.detail === 0 || startedInside || el.closest('.notif-pop')) return;
      const r = parseRoute(location.hash);
      if (unsaved) {
        if (el.closest(CONTROL)) return; // the control works, and the panel stays open
        return toast(t('task.unsaved'), 'info');
      }
      // A click on another task opens that task.
      if (el.closest('[data-task]')) return;
      const { task: id, ...q } = r.query;
      location.hash = href(r.path, q);
      focusTask(id);
    };
    // Capture phase: the listener runs before the clicked control changes the DOM.
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('click', click, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('click', click, true);
    };
  }, []);

  // Keyboard: N = new task, / = search, Esc = close the panel.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      if (e.key === 'Escape' && typing && el.closest('.drawer')) {
        el.blur();
        return;
      }
      if (e.key === 'Escape' && !typing && !document.querySelector('dialog[open]') && parseRoute(location.hash).query.task) {
        if (hasUnsavedText(document.querySelector('.drawer'))) return toast(t('task.unsaved'), 'info');
        const r = parseRoute(location.hash);
        const { task: id, ...q } = r.query;
        location.hash = href(r.path, q);
        focusTask(id);
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
      // N (a new task opens after the dialog) and ? (help) leave the task: not with unsaved text.
      if ((e.key === 'n' || e.key === 'N' || e.key === '?') && hasUnsavedText(document.querySelector('.drawer'))) {
        e.preventDefault();
        return toast(t('task.unsaved'), 'info');
      }
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        setNewTask(true);
      } else if (e.key === '?') {
        e.preventDefault();
        location.hash = href(['help']);
      } else if (e.key === '/') {
        e.preventDefault();
        search.current?.focus();
      }
    };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, []);

  const page = route.path[0];
  const listKinds: ListKind[] = ['all', 'mine', 'review', 'created'];
  const mine = baseTasks('mine', model.views, me.userId);
  const overdueMine = mine.filter((v) => dueState(v, now, model.settings.dueSoonDays) === 'overdue').length;
  // Verified tasks are hidden by default, so the counts do not include them.
  const count = (k: ListKind) => baseTasks(k, model.views, me.userId).filter((v) => v.status !== 'verified').length;
  const issues = isAdmin ? engine.issues.length : 0;
  const myName = ctx.userName(me.userId);

  return (
    <Ctx.Provider value={ctx}>
      <Shell {...props} ctx={ctx} overdueMine={overdueMine} count={count} issues={issues} myName={myName} page={page} listKinds={listKinds} search={search} setHash={setHash} newTask={newTask} setNewTask={setNewTask} toasts={toasts} refresh={refresh} updated={updated} hash={hash} />
    </Ctx.Provider>
  );
}

/**
 * A notice when the own key is revoked or the own user is removed (also by another admin while the
 * app is open: the app checks after each scan). Then each write fails: the notice tells the reason.
 */
function AccessNotice() {
  const ctx = useApp();
  const access = useMemo(() => ownAccess(ctx.engine.state, ctx.me.keyId, ctx.engine.trustRoot), [ctx.version, ctx.me.keyId]);
  if (access === 'active') return null;
  return (
    <p class="banner banner-danger trust-banner access-banner" role="alert">
      {access === 'userRemoved' ? t('access.removed') : t('access.revoked', { lock: quote(t('top.lock')), other: quote(t('gate.unlock.other')), create: quote(t('gate.key.new')) })}
    </p>
  );
}

/** The visible app. Inside the context provider, so it can use the hooks that read the context. */
interface ShellProps extends AppProps {
  ctx: AppCtx;
  overdueMine: number;
  count: (k: ListKind) => number;
  issues: number;
  myName: string;
  page: string;
  listKinds: ListKind[];
  search: preact.RefObject<HTMLInputElement | null>;
  setHash: (h: string) => void;
  newTask: boolean;
  setNewTask: (b: boolean) => void;
  toasts: Toast[];
  refresh: (m?: 'quick' | 'full') => Promise<void>;
  updated: number;
  hash: string;
}

function Shell(props: ShellProps) {
  const { ctx, overdueMine, count, issues, myName, page, listKinds, search, setHash, newTask, setNewTask, toasts, refresh, updated, hash } = props;
  const { me, demo, route, isAdmin, isVerifier, now } = ctx;
  const notif = useNotifications(props.userData);
  // A view gets a dot when a task of the view has an unread notification.
  const dotViews = useMemo(() => {
    const ids = new Set(notif.unread.map((n) => n.taskId).filter((x): x is string => !!x));
    const out = new Set<ListKind>();
    if (ids.size) for (const k of ['mine', 'review', 'created'] as const) if (baseTasks(k, ctx.views, me.userId).some((v) => ids.has(v.id) && v.status !== 'verified')) out.add(k);
    return out;
  }, [notif.unread, ctx.views, me.userId]);
  const dot = (k: ListKind) => dotViews.has(k);
  const unreadN = notif.unread.length;

  useEffect(() => {
    document.title = unreadN > 0 ? `(${unreadN}) ${t('appName')}` : t('appName');
  }, [unreadN, ctx.lang]);

  return (
    <>
      <a class="skip-link" href="#main" onClick={(e) => (e.preventDefault(), document.getElementById('main')?.focus())}>
        {t('nav.skip')}
      </a>
      {demo && <div class="demo-strip demo-banner">{t('demo.banner')}</div>}
      {isAdmin && ctx.engine.trustRootChanged && (
        <p class="banner banner-danger trust-banner" role="alert">
          {t('trust.changedAdmin')} <a href="#/admin/integrity">{t('admin.integrity')}</a>
        </p>
      )}
      <AccessNotice />
      <header class="appbar top">
        <a class="appbar-brand brand" href="#/all">
          {/* The app mark. scripts/favicon.mjs has the same letters: run `make favicon` after a change. */}
          <span class="mark" aria-hidden="true">úk</span>
          {t('appName')}
        </a>
        <form
          class="search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
          }}
        >
          <input
            ref={search}
            type="search"
            aria-label={t('top.searchLabel')}
            placeholder={`${t('top.search')}  /`}
            value={route.query.q ?? ''}
            onInput={(e) => {
              const v = (e.target as HTMLInputElement).value;
              const path = listKinds.includes(page as ListKind) ? route.path : ['all'];
              const h = href(path, { ...(listKinds.includes(page as ListKind) ? route.query : {}), q: v || undefined });
              // Replace the history entry: "Back" must not go back 1 character at a time.
              history.replaceState(null, '', h);
              setHash(h);
            }}
          />
          <Icon name="search" />
        </form>
        <button type="button" class="btn btn-primary" data-leaves-task onClick={() => setNewTask(true)} title="N">
          <Icon name="plus" />
          {t('top.new')}
        </button>
        <span class="appbar-end me">
          <button type="button" class="btn btn-icon" onClick={() => refresh('full')} aria-label={t('top.refresh')} title={t('top.refresh')}>
            <Icon name="refresh" />
          </button>
          <Bell model={notif} />
          {demo && props.demoUsers ? (
            <label>
              <span class="sr-only">{t('demo.as')}</span>
              <select value={me.userId} onChange={(e) => props.onDemoUser?.((e.target as HTMLSelectElement).value)}>
                {props.demoUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span>{myName}</span>
          )}
          <LangButton small />
          {!demo && (
            <button type="button" class="btn btn-sm" onClick={props.onLock}>
              <Icon name="lock" />
              {t('top.lock')}
            </button>
          )}
        </span>
      </header>
      {notif.ready && <StartBanner />}
      <div class="shell layout">
        <nav class="sidenav side" aria-label={t('nav.main')}>
          {listKinds
            .filter((k) => k !== 'review' || isVerifier)
            .map((k) => (
              <a key={k} href={href([k])} aria-current={page === k ? 'page' : undefined}>
                <span>{t(`nav.${k}` as Key)}</span>
                {notif.ready && dot(k) && (
                  <span class="dot" title={t('notif.dot')}>
                    <span class="sr-only">{t('notif.dot')}</span>
                  </span>
                )}
                {/* The count needs an action (count-signal) when the view has an overdue task of the user. */}
                <span class={`count badge ${k === 'mine' && overdueMine ? 'count-signal alert' : ''}`}>{count(k)}</span>
              </a>
            ))}
          {isAdmin && (
            <>
              <h2 class="sidenav-head side-head">{t('nav.admin')}</h2>
              {(['trash', 'users', 'enroll', 'tags', 'settings', 'checkpoints', 'audit', 'integrity'] as const).map((p) => (
                <a key={p} href={href(['admin', p])} aria-current={page === 'admin' && route.path[1] === p ? 'page' : undefined}>
                  <span>{t(`nav.${p}` as Key)}</span>
                  {p === 'integrity' && issues > 0 && <span class="count count-danger badge alert">{issues}</span>}
                </a>
              ))}
            </>
          )}
          <div class="sidenav-sep" />
          <a class="side-help" href={href(['help'])} aria-current={page === 'help' && route.path[1] !== 'admin' ? 'page' : undefined} title="?">
            <span>{t('help.user')}</span>
          </a>
          {isAdmin && (
            <a href={href(['help', 'admin'])} aria-current={page === 'help' && route.path[1] === 'admin' ? 'page' : undefined}>
              <span>{t('help.admin')}</span>
            </a>
          )}
          <p class="side-foot subtle small">{t('top.updated', { when: fmtRelative(new Date(updated).toISOString(), now) })}</p>
        </nav>
        <main id="main" class="main" tabIndex={-1} data-route={hash}>
          {/* An error in a page (for example the audit page) leaves the shell usable. Another page removes the message. */}
          <ErrorBoundary resetKey={route.path.join('/')}>
            {listKinds.includes(page as ListKind) ? (
              <TaskList kind={page as ListKind} />
            ) : page === 'admin' ? (
              <AdminPage page={route.path[1] ?? 'users'} />
            ) : page === 'help' ? (
              <HelpPage guide={route.path[1] === 'admin' ? 'admin' : 'user'} />
            ) : (
              <TaskList kind="all" />
            )}
          </ErrorBoundary>
        </main>
        {route.query.task && (
          <ErrorBoundary key={route.query.task} kind="drawer" onClose={() => ctx.setQuery({ task: undefined })}>
            <TaskPanel id={route.query.task} />
          </ErrorBoundary>
        )}
      </div>
      {newTask && <NewTaskDialog onClose={() => setNewTask(false)} />}
      <Footer helpHref={href(['help'])} />
      <div class="toasts" role="status" aria-live="polite">
        {toasts.map((x) => (
          <div key={x.id} class={`toast toast-${x.kind} ${x.kind === 'ok' ? 'toast-success' : x.kind === 'error' ? 'toast-danger' : ''}`}>
            {x.kind === 'ok' && <Icon name="check" />}
            {x.kind === 'error' && <Icon name="alert" />}
            <span>{x.text}</span>
          </div>
        ))}
      </div>
    </>
  );
}

