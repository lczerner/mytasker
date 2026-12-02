// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Start screens for a real shared folder: browser check, folder, trust root, key, enrollment.
import { createEnrollment, enrollmentPath, Engine, fingerprint, FsaStorage, isValidDisplayName, TRUST_ROOT_PATH, uuidv7, WrongPassphraseError, type EnrollmentRequest, type MasterKeyFile, type TrustRoot } from 'oplog-core';
import { useEffect, useRef, useState } from 'preact/hooks';
import { CACHE_SAVE_DELAY_MS, CACHE_SAVE_MAX_WAIT_MS, createCacheSaver, type CacheSaver } from '../app/cachesave';
import { openTextFile, saveTextFile } from '../app/files';
import { deleteDb } from '../app/idb';
import { folderState, newKeyProblem, prepareEngine, readTrustRoot, requestState, writeRequest } from '../app/start';
import {
  checkSupport,
  createKey,
  forgetRoot,
  installIdOf,
  isEmbedded,
  isInside,
  knownKeyId,
  loadCache,
  loadKnownTrustRoot,
  loadUserData,
  parseKeyFile,
  pickRoot,
  rootPermission,
  savedRoot,
  saveCache,
  saveUserData,
  hasStoredValue,
  storedKeyFile,
  storeKeyFile,
  unlock,
  type Unlocked,
} from '../app/session';
import { ENROLL_FORMAT, LIMITS } from '../domain/constants';
import { domain } from '../domain/domain';
import { ownAccess, settingsOf } from '../domain/state';
import { App } from './App';
import { Footer } from './Footer';
import { t, type Key } from './i18n';
import { LangButton, useLang } from './lang';
import { RootList } from './widgets';

type Root = FileSystemDirectoryHandle;

/** The first checks (before any user action) normally take less than 1 s. */
const START_TIMEOUT_MS = 15_000;
/** Set by the reset button: the next page load deletes the database before any other IndexedDB access. */
const RESET_FLAG = 'mytasker-reset';
const RESET_STEP = 'reset of the browser data (IndexedDB)';

type Step =
  | { s: 'loading' }
  | { s: 'error'; reason: string; retry: () => void; resetFailed?: boolean }
  | { s: 'unsupported'; problems: string[] }
  | { s: 'embedded' }
  | { s: 'pick'; error?: string; errorKey?: Key }
  | { s: 'permission'; root: Root }
  // stored: the master key file of this browser (ADR 0016), for example of another app. keyId: the key ID of this app for it, if this browser unlocked it before.
  // withKey: the user chose to create the installation with the stored key file.
  | { s: 'install'; root: Root; stored?: MasterKeyFile; keyId?: string; withKey?: boolean }
  | { s: 'badTrustRoot'; root: Root; reason: string }
  | { s: 'key'; root: Root; stored?: MasterKeyFile; keyId?: string }
  // back: the step before (the "Zpět" button).
  | { s: 'create'; root: Root; bootstrap: boolean; back: Step }
  | { s: 'waiting'; root: Root; u: Unlocked; engine: Engine; sent: boolean; problem: 'broken' | 'badName' | null }
  | { s: 'removed'; root: Root }
  | { s: 'app'; root: Root; u: Unlocked; engine: Engine; installId: string; saver: CacheSaver };

export function Gate() {
  useLang(); // a change of the language renders the start screens and the app again
  const [step, setStep] = useState<Step>({ s: 'loading' });

  /** Runs a step function. An error shows a message with "try again" (never an endless "loading"). */
  const guard = (f: () => Promise<void>) => async () => {
    try {
      await f();
    } catch (e) {
      setStep({ s: 'error', reason: (e as Error).message, retry: () => void guard(f)() });
    }
  };

  useEffect(() => {
    // A browser call that never ends (seen with IndexedDB data in Edge) must not give an endless
    // "loading": after the timeout, show the error screen with the step. If the step ends later,
    // its result replaces only that error screen, not a step that the user reached since then.
    let at = 'browser check';
    let timedOut: Step | null = null;
    const timer = setTimeout(() => {
      timedOut = { s: 'error', reason: `The start did not end in ${START_TIMEOUT_MS / 1000} s. Step: ${at}.`, retry: () => location.reload(), resetFailed: at === RESET_STEP };
      setStep(timedOut);
    }, START_TIMEOUT_MS);
    const set = (next: Step) => setStep((cur) => (timedOut === null || cur === timedOut ? next : cur));
    const mark = (s: string) => (at = s);
    void (async () => {
      try {
        if (isEmbedded()) return set({ s: 'embedded' }); // before any storage access: it can throw there
        if (sessionStorage.getItem(RESET_FLAG)) {
          sessionStorage.removeItem(RESET_FLAG); // 1 try only: no reload loop
          mark(RESET_STEP);
          try {
            await deleteDb();
          } catch (e) {
            return set({ s: 'error', reason: (e as Error).message, retry: () => location.reload(), resetFailed: true });
          }
        }
        mark('browser check');
        const sup = await checkSupport();
        if (!sup.ok) return set({ s: 'unsupported', problems: sup.problems });
        mark('saved folder (IndexedDB)');
        const root = await savedRoot();
        if (!root) return set({ s: 'pick' });
        mark('folder permission');
        set((await rootPermission(root, false)) === 'granted' ? await rootStep(root, mark) : { s: 'permission', root });
      } catch (e) {
        set({ s: 'error', reason: (e as Error).message, retry: () => location.reload() });
      } finally {
        clearTimeout(timer);
      }
    })();
  }, []);

  const afterRoot = async (root: Root) => setStep(await rootStep(root));

  const start = (root: Root, u: Unlocked) =>
    guard(async () => {
      setStep({ s: 'loading' });
      const storage = new FsaStorage(root);
      const tr = await readTrustRoot(storage);
      if (tr.error !== null) return setStep({ s: 'badTrustRoot', root, reason: tr.error });
      const installId = await installIdOf(tr.text ?? '');
      const engine = new Engine(storage, domain);
      // The known trust root of this folder first, then the cache: a changed trust root (also a
      // rollback to an older file with an older cache) shows as a 'trust-root' issue.
      const known = await loadKnownTrustRoot(root);
      await prepareEngine(engine, known, () => loadCache(engine, u, installId));
      await engine.scan('full');
      const owner = domain.keyOwner(engine.state, u.keyId);
      if (owner === null) {
        const req = await requestState(storage, u);
        return setStep({ s: 'waiting', root, u, engine, sent: req === 'ok', problem: req === 'broken' || req === 'badName' ? req : null });
      }
      if (ownAccess(engine.state, u.keyId, engine.trustRoot) === 'userRemoved') return setStep({ s: 'removed', root });
      // A revoked key opens the app: the user can read, and the app shows a notice (App, AccessNotice).
      const saver = createCacheSaver(() => saveCache(engine, u, installId), { delayMs: CACHE_SAVE_DELAY_MS, maxWaitMs: CACHE_SAVE_MAX_WAIT_MS, version: () => cacheVersion(engine) });
      // The cache is only an optimization. On the first start in this browser, also keep the trust
      // root that the engine read first as the known trust root of the folder.
      void saver.saveNow(() => saveCache(engine, u, installId, known ? undefined : root));
      setStep({ s: 'app', root, u, engine, installId, saver });
    })();

  // Save the cache when the page becomes hidden or closes (best effort: the browser can stop the
  // page before the save ends). The scheduled save covers the other cases.
  useEffect(() => {
    if (step.s !== 'app') return;
    const saver = step.saver;
    const hidden = () => {
      if (document.visibilityState === 'hidden') void saver.flush();
    };
    const pagehide = () => void saver.flush();
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', pagehide);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', pagehide);
      saver.dispose();
    };
  }, [step]);

  // The stored copy stays: other apps use it. Another file replaces it only after its unlock.
  const otherKey = (root: Root) => setStep({ s: 'key', root });

  switch (step.s) {
    case 'loading':
      return <Screen title={t('appName')}>{<p>{t('gate.loading')}</p>}</Screen>;
    case 'error':
      return (
        <Screen title={t('appName')}>
          <p class="error">{t('gate.errorGeneric')}</p>
          <details class="small">
            <summary>{t('admin.techDetail')}</summary>
            <code>{step.reason}</code>
          </details>
          <div class="row wrap">
            <button type="button" class="btn btn-primary" onClick={step.retry}>
              {t('gate.retry')}
            </button>
            <button class="btn" type="button" onClick={async () => (await forgetRoot().catch(() => undefined), setStep({ s: 'pick' }))}>
              {t('top.changeFolder')}
            </button>
          </div>
          {step.resetFailed && <p class="notice note">{t('gate.reset.failed')}</p>}
          <ResetBrowserData />
        </Screen>
      );
    case 'embedded':
      return (
        <Screen title={t('gate.embedded.title')}>
          <p>{t('gate.embedded.text')}</p>
          <ol>
            <li>{t('gate.embedded.sync')}</li>
            <li>{t('gate.embedded.keep')}</li>
            <li>{t('gate.embedded.open')}</li>
            <li>{t('gate.embedded.pick')}</li>
          </ol>
        </Screen>
      );
    case 'unsupported':
      return (
        <Screen title={t('gate.unsupported.title')}>
          <p>{t('gate.unsupported.text')}</p>
          <ul>
            {step.problems.map((p) => (
              <li key={p}>{t(`gate.unsupported.${p}` as Key)}</li>
            ))}
          </ul>
        </Screen>
      );
    case 'pick':
      return (
        <Screen title={t('gate.pick.title')}>
          <p>{t('gate.pick.text')}</p>
          {step.errorKey && <p class="error">{t(step.errorKey)}</p>}
          {step.error && <p class="error">{step.error}</p>}
          <button
            type="button"
            class="btn btn-primary"
            onClick={async () => {
              let root: Root;
              try {
                root = await pickRoot();
              } catch (e) {
                const name = (e as Error).name;
                // SecurityError: the page is embedded in a way that isEmbedded() does not detect.
                if (name === 'SecurityError') setStep({ s: 'embedded' });
                else if (name !== 'AbortError') setStep({ s: 'pick', error: (e as Error).message });
                return;
              }
              await guard(() => afterRoot(root))();
            }}
          >
            {t('gate.pick.button')}
          </button>
        </Screen>
      );
    case 'permission':
      return (
        <Screen title={t('gate.pick.title')}>
          <div class="row wrap">
            <button type="button" class="btn btn-primary" onClick={guard(async () => ((await rootPermission(step.root, true)) === 'granted' ? afterRoot(step.root) : setStep({ s: 'pick' })))}>
              {t('gate.permission', { name: step.root.name })}
            </button>
            <button class="btn" type="button" onClick={() => setStep({ s: 'pick' })}>
              {t('top.changeFolder')}
            </button>
          </div>
        </Screen>
      );
    case 'install':
      if (step.stored && step.withKey)
        return (
          <SetupWithKey
            step={step}
            stored={step.stored}
            onDone={(u) => start(step.root, u)}
            onBack={() => setStep({ ...step, withKey: false })}
            onPick={() => setStep({ s: 'pick' })}
          />
        );
      // With a stored key file, the user probably expects an existing folder (for example one that
      // OneDrive did not sync yet): "Změnit složku" is the primary button, and the setup needs a click.
      return (
        <Screen title={t('gate.newInstall.title')}>
          <p>{t('gate.newInstall.text')}</p>
          <div class="row wrap">
            {step.stored && (
              <button class="btn" type="button" onClick={() => setStep({ ...step, withKey: true })}>
                {t('gate.setupWithKey.button')}
              </button>
            )}
            <button type="button" class={step.stored ? 'btn' : 'btn btn-primary'} onClick={() => setStep({ s: 'create', root: step.root, bootstrap: true, back: step })}>
              {t('gate.newInstall.button')}
            </button>
            <button type="button" class={step.stored ? 'btn btn-primary' : 'btn'} onClick={() => setStep({ s: 'pick' })}>
              {t('top.changeFolder')}
            </button>
          </div>
        </Screen>
      );
    case 'badTrustRoot':
      return (
        <Screen title={t('gate.badTrustRoot.title')}>
          <p class="error">{t('gate.badTrustRoot.text')}</p>
          <details class="small">
            <summary>{t('admin.techDetail')}</summary>
            <code>{step.reason}</code>
          </details>
          <div class="row wrap">
            <button type="button" class="btn btn-primary" onClick={guard(() => afterRoot(step.root))}>
              {t('gate.retry')}
            </button>
            <button class="btn" type="button" onClick={async () => (await forgetRoot().catch(() => undefined), setStep({ s: 'pick' }))}>
              {t('top.changeFolder')}
            </button>
          </div>
        </Screen>
      );
    case 'key':
      return (
        <KeyStep
          step={step}
          onUnlocked={(u) => start(step.root, u)}
          // "Zpět" returns to the stored key file (also after "Použít jiný klíč"): the note of the
          // create step tells the user to use it.
          onCreate={guard(async () => {
            const stored = await storedKeyFile();
            const back: Step = stored ? { s: 'key', root: step.root, stored, keyId: await knownKeyId(stored) } : step;
            setStep({ s: 'create', root: step.root, bootstrap: false, back });
          })}
          setStep={setStep}
        />
      );
    case 'create':
      return <CreateStep root={step.root} bootstrap={step.bootstrap} onDone={(u) => start(step.root, u)} onBack={() => setStep(step.back)} />;
    case 'waiting':
      return <Waiting step={step} onApproved={() => start(step.root, step.u)} />;
    case 'removed':
      return (
        <Screen title={t('appName')}>
          <p>{t('gate.removed')}</p>
          <div class="row wrap">
            <button class="btn" type="button" onClick={() => otherKey(step.root)}>
              {t('gate.unlock.other')}
            </button>
            <button class="btn" type="button" onClick={async () => (await forgetRoot().catch(() => undefined), setStep({ s: 'pick' }))}>
              {t('top.changeFolder')}
            </button>
          </div>
        </Screen>
      );
    case 'app':
      return (
        <App
          engine={step.engine}
          storage={step.engine.storage}
          me={{ userId: domain.keyOwner(step.engine.state, step.u.keyId)!, keyId: step.u.keyId, signer: step.u.signer }}
          demo={false}
          onChange={() => step.saver.changed()}
          saveCache={(withKnownTrustRoot) => step.saver.saveNow(() => saveCache(step.engine, step.u, step.installId, withKnownTrustRoot ? step.root : undefined))}
          onLock={() => location.reload()}
          userData={{ load: (name) => loadUserData(step.u, step.installId, name), save: (name, value) => saveUserData(step.u, step.installId, name, value) }}
        />
      );
  }
}

/**
 * Changes when the known ops change: a new op gives a new audit entry, and a new op at the end of
 * a chain changes its head. The cache saver compares it with the value at the last save.
 */
function cacheVersion(engine: Engine): string {
  return `${engine.audit.length}|${engine.trustRootHash ?? ''}|${engine
    .heads()
    .map((h) => `${h.scope}/${h.keyId}/${h.seq}/${h.hash}`)
    .join(',')}`;
}

function Screen({ title, children }: { title: string; children: preact.ComponentChildren }) {
  return (
    <>
      <main class="gate">
        <div class="gate-box">
          <div class="gate-top">
            <span class="mark" aria-hidden="true">
              úk
            </span>
            <p class="brand">{t('appName')}</p>
            <span class="spacer" />
            <LangButton small />
          </div>
          <div class="gate-body">
            <h1>{title}</h1>
            {children}
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}

/** The step after the folder is known (no state change: the caller sets the step). */
async function rootStep(root: Root, mark: (step: string) => void = () => undefined): Promise<Step> {
  const storage = new FsaStorage(root);
  mark('shared folder read');
  if ((await storage.list('app')) === null) return { s: 'pick', errorKey: 'gate.wrongFolder' };
  // An empty or damaged trust root, or a missing one in a folder with op data, is not a new installation.
  const f = await folderState(storage, await loadKnownTrustRoot(root));
  if (f.s === 'bad') return { s: 'badTrustRoot', root, reason: f.reason };
  mark('saved key (IndexedDB)');
  const stored = await storedKeyFile();
  const keyId = stored ? await knownKeyId(stored) : undefined;
  if (f.s === 'install') return { s: 'install', root, stored, keyId };
  return { s: 'key', root, stored, keyId };
}

/**
 * Deletes the data of the app in this browser (after a confirmation). The delete runs after a
 * reload, before any IndexedDB access: in this page, a request that never ended can block it.
 */
function ResetBrowserData() {
  const [ask, setAsk] = useState(false);
  if (!ask)
    return (
      <button type="button" class="btn-link" onClick={() => setAsk(true)}>
        {t('gate.reset.button')}
      </button>
    );
  return (
    <div class="stack">
      <p class="notice note">{t('gate.reset.confirm')}</p>
      <div class="row wrap">
        <button type="button" class="btn btn-danger" onClick={() => (sessionStorage.setItem(RESET_FLAG, '1'), location.reload())}>
          {t('gate.reset.do')}
        </button>
        <button class="btn" type="button" onClick={() => setAsk(false)}>
          {t('dlg.cancel')}
        </button>
      </div>
    </div>
  );
}

/** The fingerprints of the root admins (security-model §2.5): users compare them with the admin. */
function TrustRootInfo({ root }: { root: Root }) {
  const [tr, setTr] = useState<TrustRoot | null>(null);
  useEffect(() => {
    void readTrustRoot(new FsaStorage(root))
      .then(({ text, error }) => setTr(error === null ? (JSON.parse(text ?? 'null') as TrustRoot | null) : null))
      .catch(() => setTr(null));
  }, [root]);
  if (!tr?.roots.length) return null;
  return (
    <div class="muted small">
      {t('gate.fingerprint')}:
      <RootList trustRoot={tr} />
    </div>
  );
}

function KeyStep({ step, onUnlocked, onCreate, setStep }: { step: Extract<Step, { s: 'key' }>; onUnlocked: (u: Unlocked) => void; onCreate: () => void; setStep: (s: Step) => void }) {
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Key | null>(null);
  const open = async () => {
    try {
      const f = await openTextFile();
      if (!f) return;
      if (await isInside(step.root, f.handle)) return setErr('gate.key.inside');
      const k = parseKeyFile(f.text);
      // Not stored yet: the copy of the other apps changes only after a successful unlock.
      setStep({ ...step, stored: k, keyId: await knownKeyId(k) });
    } catch {
      setErr('gate.key.notKey');
    }
  };
  if (!step.stored)
    return (
      <Screen title={t('gate.key.title')}>
        {err && <p class="error">{t(err)}</p>}
        <div class="stack">
          <button type="button" class="btn btn-primary" onClick={open}>
            {t('gate.key.open')}
          </button>
          <button class="btn" type="button" onClick={onCreate}>
            {t('gate.key.new')}
          </button>
        </div>
        <TrustRootInfo root={step.root} />
      </Screen>
    );
  return (
    <Screen title={t('gate.unlock.title')}>
      <p>
        <strong>{step.stored.displayName}</strong>
        {step.keyId && (
          <>
            {' · '}
            <code>{fingerprint(step.keyId)}</code>
          </>
        )}
      </p>
      <form
        class="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const u = await unlock(step.stored!, pass);
            await storeKeyFile(u.keyFile); // the file of this browser for all apps (ADR 0016)
            onUnlocked(u);
          } catch (x) {
            console.warn(x);
            setErr(x instanceof WrongPassphraseError ? 'gate.unlock.wrong' : 'gate.errorGeneric');
            setBusy(false);
          }
        }}
      >
        <label>
          {t('gate.unlock.pass')}
          <input type="password" autoFocus required autoComplete="current-password" value={pass} onInput={(e) => setPass((e.target as HTMLInputElement).value)} />
        </label>
        {err && <p class="error">{t(err)}</p>}
        <button type="submit" class="btn btn-primary" disabled={busy}>
          {t('gate.unlock.button')}
        </button>
        <button
          type="button"
          class="btn-link"
          onClick={() => setStep({ ...step, stored: undefined, keyId: undefined })}
        >
          {t('gate.unlock.other')}
        </button>
      </form>
      <TrustRootInfo root={step.root} />
    </Screen>
  );
}

function keyFileName(name: string): string {
  return `${name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'klic'}.oplogkey.json`;
}

/** The trust root of a new installation: the user of `u` is the first admin. */
const firstAdminRoot = (u: Unlocked): TrustRoot => ({
  v: 1,
  roots: [{ userId: uuidv7(), displayName: u.displayName, keyId: u.keyId, alg: 'Ed25519', publicKey: u.publicKey, cutoffs: null }],
});

/** A new installation with the stored master key file (for example of another app): no new key. */
function SetupWithKey({ step, stored, onDone, onBack, onPick }: { step: Extract<Step, { s: 'install' }>; stored: MasterKeyFile; onDone: (u: Unlocked) => void; onBack: () => void; onPick: () => void }) {
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Key | null>(null);
  return (
    <Screen title={t('gate.setupWithKey.title')}>
      <p>{t('gate.setupWithKey.text')}</p>
      <p>
        <strong>{stored.displayName}</strong>
        {step.keyId && (
          <>
            {' · '}
            <code>{fingerprint(step.keyId)}</code>
          </>
        )}
      </p>
      <form
        class="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          let u: Unlocked;
          try {
            u = await unlock(stored, pass);
          } catch (x) {
            console.warn(x);
            setErr(x instanceof WrongPassphraseError ? 'gate.unlock.wrong' : 'gate.errorGeneric');
            return setBusy(false);
          }
          try {
            await new FsaStorage(step.root).writeNew(TRUST_ROOT_PATH, JSON.stringify(firstAdminRoot(u), null, 2));
            onDone(u);
          } catch (x) {
            console.warn(x);
            setErr('gate.errorGeneric');
            setBusy(false);
          }
        }}
      >
        <label>
          {t('gate.unlock.pass')}
          <input type="password" autoFocus required autoComplete="current-password" value={pass} onInput={(e) => setPass((e.target as HTMLInputElement).value)} />
        </label>
        {err && <p class="error">{t(err)}</p>}
        <button type="submit" class="btn btn-primary" disabled={busy}>
          {t('gate.setupWithKey.button')}
        </button>
        <div class="row wrap">
          <button class="btn" type="button" onClick={onBack}>
            {t('gate.back')}
          </button>
          <button class="btn" type="button" onClick={onPick}>
            {t('top.changeFolder')}
          </button>
        </div>
      </form>
    </Screen>
  );
}

function CreateStep({ root, bootstrap, onDone, onBack }: { root: Root; bootstrap: boolean; onDone: (u: Unlocked) => void; onBack: () => void }) {
  const [name, setName] = useState('');
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [err, setErr] = useState<Key | null>(null);
  const [busy, setBusy] = useState(false);
  // The key is created 1 time. If the save of the key file is cancelled, the user saves again with the SAME key.
  const [made, setMade] = useState<{ u: Unlocked } | null>(null);
  // The shared key database has a key file that this app can use, or a value that it cannot use (for
  // example a newer format of another app). A new key file replaces it in all apps of this browser.
  const [stored, setStored] = useState<'none' | 'usable' | 'other'>('none');
  useEffect(() => void (async () => setStored((await storedKeyFile()) ? 'usable' : (await hasStoredValue()) ? 'other' : 'none'))(), []);

  const finish = async (m: { u: Unlocked }) => {
    const r = await saveTextFile(keyFileName(m.u.displayName), JSON.stringify(m.u.keyFile, null, 2), 'application/json', t('file.keyDescription'), (h) => isInside(root, h));
    if (!r.saved) {
      setErr(r.reason === 'forbidden' ? 'gate.key.inside' : 'gate.key.saveCancelled');
      return;
    }
    // Only after the key file is saved: keep the copy for all apps (ADR 0016) and write the trust root or the access request.
    await storeKeyFile(m.u.keyFile);
    const storage = new FsaStorage(root);
    if (bootstrap) {
      await storage.writeNew(TRUST_ROOT_PATH, JSON.stringify(firstAdminRoot(m.u), null, 2));
    } else {
      const req = await createEnrollment(ENROLL_FORMAT, m.u.displayName, m.u.keyId, m.u.publicKey, new Date(), m.u.signer.sign);
      // A damaged request file of an earlier try: the waiting screen shows the error (requestState).
      await writeRequest(storage, req);
    }
    onDone(m.u);
  };

  const submit = async () => {
    setErr(null);
    if (!made) {
      // The name rule of the access request (oplog-core) is checked before the key is made.
      const problem = newKeyProblem(name, p1, p2);
      if (problem) return setErr(`gate.create.${problem}`);
    }
    setBusy(true);
    try {
      let m = made;
      if (!m) {
        m = { u: await createKey(name.trim(), p1) };
        setMade(m);
      }
      await finish(m);
    } catch (e) {
      console.warn(e);
      setErr('gate.errorGeneric');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Screen title={bootstrap ? t('gate.newInstall.title') : t('gate.create.title')}>
      {stored !== 'none' && <p class="notice note">{t(stored === 'usable' ? 'gate.create.replacesKey' : 'gate.create.replacesKeyOther')}</p>}
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label>
          {t('gate.create.name')}
          <input type="text" required autoFocus autoComplete="name" disabled={!!made} maxLength={LIMITS.displayName} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </label>
        {!made && (
          <>
            <label>
              {t('gate.create.pass')}
              <input type="password" required minLength={12} autoComplete="new-password" value={p1} onInput={(e) => setP1((e.target as HTMLInputElement).value)} />
            </label>
            <label>
              {t('gate.create.pass2')}
              <input type="password" required minLength={12} autoComplete="new-password" value={p2} onInput={(e) => setP2((e.target as HTMLInputElement).value)} />
            </label>
          </>
        )}
        <p class="notice note">{t('gate.create.saveHint')}</p>
        {err && <p class="error">{t(err)}</p>}
        <div class="row wrap">
          <button type="submit" class="btn btn-primary" disabled={busy}>
            {bootstrap ? t('gate.newInstall.button') : t('gate.create.save')}
          </button>
          {/* Not after the key is made: the user must save that key file (the same key). */}
          {!made && (
            <button class="btn" type="button" disabled={busy} onClick={onBack}>
              {t('gate.back')}
            </button>
          )}
        </div>
      </form>
      <TrustRootInfo root={root} />
    </Screen>
  );
}

/**
 * The notice in the waiting step after a change of the trust root. An attack that replaces the
 * root admins sends all users to this step: they must not make a new key, but call an admin.
 */
function TrustRootChanged({ known, current }: { known: TrustRoot | null; current: TrustRoot | null }) {
  return (
    <div class="notice notice-warning warn" role="alert">
      <p>{t('trust.changedWaiting')}</p>
      {known && (
        <div class="small">
          {t('trust.knownRoots')}:
          <RootList trustRoot={known} />
        </div>
      )}
      <div class="small">
        {t('trust.currentRoots')}:
        <RootList trustRoot={current} />
      </div>
    </div>
  );
}

function Waiting({ step, onApproved }: { step: Extract<Step, { s: 'waiting' }>; onApproved: () => void }) {
  const secs = settingsOf(step.engine.state).pollSeconds;
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const [sent, setSent] = useState(step.sent);
  const [err, setErr] = useState<Key | null>(step.problem === 'broken' ? 'gate.enroll.broken' : step.problem === 'badName' ? 'gate.enroll.nameInvalid' : null);
  useEffect(() => {
    timer.current = setInterval(async () => {
      try {
        await step.engine.scan('full');
        if (domain.keyOwner(step.engine.state, step.u.keyId) !== null) {
          clearInterval(timer.current);
          onApproved();
        }
      } catch (e) {
        console.warn(e);
        setErr('gate.errorGeneric');
      }
    }, secs * 1000);
    return () => clearInterval(timer.current);
  }, []);
  const k = step.u;
  const send = async () => {
    setErr(null);
    // The name in an older key file can have characters that the request does not permit.
    if (!isValidDisplayName(k.displayName)) return setErr('gate.enroll.nameInvalid');
    try {
      const req: EnrollmentRequest = await createEnrollment(ENROLL_FORMAT, k.displayName, k.keyId, k.publicKey, new Date(), step.u.signer.sign);
      // An existing request file must be a valid request of this key (a failed write can leave a damaged file).
      const r = await writeRequest(step.engine.storage, req);
      if (r === 'ok') setSent(true);
      else setErr(r === 'badName' ? 'gate.enroll.nameInvalid' : 'gate.enroll.broken');
    } catch (e) {
      console.warn(e);
      setErr('gate.errorGeneric');
    }
  };
  return (
    <Screen title={t('gate.enroll.title')}>
      {step.engine.trustRootChanged && <TrustRootChanged known={step.engine.knownTrustRoot} current={step.engine.trustRoot} />}
      {sent ? (
        <>
          <p>{t('gate.enroll.sent')}</p>
          <p class="fingerprint big">
            <code dir="ltr">{fingerprint(step.u.keyId)}</code>
          </p>
          <p class="muted">{t('gate.enroll.waiting', { s: secs })}</p>
        </>
      ) : (
        <button type="button" class="btn btn-primary" onClick={send}>
          {t('gate.enroll.send')}
        </button>
      )}
      {err && <p class="error">{t(err)}</p>}
      {err === 'gate.enroll.broken' && <code class="small wrap-anywhere">{enrollmentPath(k.displayName, k.keyId)}</code>}
      <TrustRootInfo root={step.root} />
    </Screen>
  );
}
