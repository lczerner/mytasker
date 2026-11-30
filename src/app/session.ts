// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Browser session: shared folder handle, signing key, encrypted cache (ADR 0006).
import {
  createMasterKeyFile, decryptJson, deriveAppKey, deriveCacheKek, encryptJson, generateAesKey, isEd25519Supported, isMasterKeyFile, sha256Hex, signBytes,
  unlockMaster, unwrapAesKey, wrapAesKey, type Engine, type EngineCache, type MasterKeyFile, type Signer, type TrustRoot,
} from 'oplog-core';
import { APP_ID } from '../domain/constants';
import { idbDel, idbGet, idbSet, sharedKeyGet, sharedKeySet } from './idb';

/** An unlocked key: the master key file, and the key of this app that comes from it (ADR 0016). */
export interface Unlocked {
  keyFile: MasterKeyFile;
  keyId: string;
  publicKey: string;
  displayName: string;
  signer: Signer;
  /** Wraps the random keys of the encrypted cache and of the per-user data. Only this app has it. */
  cacheKek: CryptoKey;
}

export interface Support {
  ok: boolean;
  problems: ('fsa' | 'secure' | 'idb' | 'ed25519')[];
}

export async function checkSupport(): Promise<Support> {
  const problems: Support['problems'] = [];
  if (typeof (window as any).showDirectoryPicker !== 'function') problems.push('fsa');
  if (!window.isSecureContext) problems.push('secure');
  if (typeof indexedDB === 'undefined') problems.push('idb');
  if (!globalThis.crypto?.subtle || !(await isEd25519Supported())) problems.push('ed25519');
  return { ok: problems.length === 0, problems };
}

/**
 * True if the page runs inside a frame or as a sandboxed web page (for example the file preview of
 * SharePoint on the web), not from a file. The browser blocks the folder picker there,
 * and the storage access can throw.
 */
export const isEmbedded = (): boolean => window.top !== window || (location.protocol !== 'file:' && window.origin === 'null');

// ---- Shared folder (the handle is stored: accepted risk, Q-22) ------------------------------

const ROOT = 'rootHandle';

export async function pickRoot(): Promise<FileSystemDirectoryHandle> {
  const h: FileSystemDirectoryHandle = await (window as any).showDirectoryPicker({ id: 'mytasker-root', mode: 'readwrite' });
  await idbSet(ROOT, h);
  return h;
}

export async function savedRoot(): Promise<FileSystemDirectoryHandle | undefined> {
  try {
    return await idbGet<FileSystemDirectoryHandle>(ROOT);
  } catch {
    return undefined;
  }
}

export const forgetRoot = () => idbDel(ROOT);

/** 'granted' | 'prompt' | 'denied'. requestPermission needs a user gesture. */
export async function rootPermission(h: FileSystemDirectoryHandle, request: boolean): Promise<string> {
  const opts = { mode: 'readwrite' };
  const a = h as any;
  let s = await a.queryPermission(opts);
  if (s !== 'granted' && request) s = await a.requestPermission(opts);
  return s;
}

/** True if the handle is inside the shared folder (the key file must NOT be there). */
export async function isInside(root: FileSystemDirectoryHandle, h: FileSystemHandle): Promise<boolean> {
  try {
    return (await root.resolve(h)) !== null;
  } catch {
    return false;
  }
}

// ---- Key (the master key file, encrypted with the passphrase, ADR 0016) -------------------------

/** The stored copy of the master key file of this browser profile (shared by all apps), or undefined. */
export const storedKeyFile = (): Promise<MasterKeyFile | undefined> =>
  sharedKeyGet().then((k) => (isMasterKeyFile(k) ? k : undefined), () => undefined);

/**
 * True if the shared database has a stored value, also one that this app does not accept (for
 * example a newer format of another app). A new key file would replace it in all apps.
 */
export const hasStoredValue = (): Promise<boolean> => sharedKeyGet().then((k) => k !== undefined, () => false);

/**
 * Stores the copy of the master key file for all apps of this browser profile. Call it only after
 * the user saved a new key file, or after a successful unlock of an opened file: a new file
 * replaces the copy that the other apps use.
 */
export const storeKeyFile = (k: MasterKeyFile) => sharedKeySet(k);

/**
 * The key ID of this app for a key file, from an earlier unlock in this browser (not secret). The
 * key ID comes from the master secret, so it is not known before the first unlock. The record key
 * contains `wrappedMaster`, which identifies the file.
 */
const appKeyId = (keyFile: MasterKeyFile) => `appKeyId:${keyFile.wrappedMaster}`;

export async function knownKeyId(keyFile: MasterKeyFile): Promise<string | undefined> {
  try {
    const r = await idbGet<unknown>(appKeyId(keyFile));
    return typeof r === 'string' ? r : undefined;
  } catch {
    return undefined;
  }
}

/** Creates a new master key file and unlocks it. The caller stores it (storeKeyFile) only after the key file is saved by the user. */
export async function createKey(displayName: string, passphrase: string, iterations?: number): Promise<Unlocked> {
  const keyFile = await createMasterKeyFile(passphrase, displayName, new Date(), iterations);
  return unlock(keyFile, passphrase);
}

/** Unlocks the master key file and derives the keys of this app. Throws WrongPassphraseError for a wrong passphrase. */
export async function unlock(keyFile: MasterKeyFile, passphrase: string): Promise<Unlocked> {
  const master = await unlockMaster(keyFile, passphrase);
  const { keyId, publicKey, privateKey } = await deriveAppKey(master, APP_ID);
  const cacheKek = await deriveCacheKek(master, APP_ID);
  await idbSet(appKeyId(keyFile), keyId).catch(() => undefined);
  return { keyFile, keyId, publicKey, displayName: keyFile.displayName, cacheKek, signer: { keyId, sign: (b) => signBytes(privateKey, b) } };
}

/** Parses the text of a master key file. Throws if it is not one (for example an old key file of 1 app). */
export function parseKeyFile(text: string): MasterKeyFile {
  const k: unknown = JSON.parse(text);
  if (!isMasterKeyFile(k)) throw new Error('not a key file');
  return k;
}

// ---- Encrypted cache --------------------------------------------------------------------------

interface CacheRecord {
  keyId: string;
  wrapped: { iv: string; wrapped: string };
  box: { iv: string; ct: string };
}

/**
 * The cache and the per-user data are stored per installation and key. `installId` is a short
 * hash of the trust root (not the folder name: 2 folders can have the same name).
 */
const cacheId = (installId: string, keyId: string) => `cache:${installId}:${keyId}`;

export async function installIdOf(trustRootText: string): Promise<string> {
  return (await sha256Hex(trustRootText)).slice(0, 16);
}

export async function loadCache(engine: Engine, u: Unlocked, rootName: string): Promise<boolean> {
  try {
    const rec = await idbGet<CacheRecord>(cacheId(rootName, u.keyId));
    if (!rec || rec.keyId !== u.keyId) return false;
    const key = await unwrapAesKey(rec.wrapped, u.cacheKek);
    await engine.importCache(await decryptJson<EngineCache>(key, rec.box));
    return true;
  } catch {
    return false; // damaged or from another key: rebuild from the shared folder
  }
}

/**
 * Saves the encrypted cache. With `knownRoot`, it also stores the known trust root of the engine as
 * the known trust root of that folder: only after the first start in this browser, and after an
 * admin confirmed the trust root in this session (a debounced save of another tab must not write
 * back an older known trust root).
 */
export async function saveCache(engine: Engine, u: Unlocked, rootName: string, knownRoot?: FileSystemDirectoryHandle): Promise<void> {
  const key = await generateAesKey(true);
  const cache = engine.exportCache();
  const rec: CacheRecord = { keyId: u.keyId, wrapped: await wrapAesKey(key, u.cacheKek), box: await encryptJson(key, cache) };
  await idbSet(cacheId(rootName, u.keyId), rec);
  if (knownRoot && cache.trustRoot) await saveKnownTrustRoot(knownRoot, cache.trustRoot);
}

// ---- Known trust roots of the folders (public data: not encrypted) ------------------------------

/**
 * The trust root that this browser knows for a folder: the first one that it read, or the one
 * that an admin confirmed (Engine.acknowledgeTrustRoot). The cache ID depends on the content of
 * app/trust-root.json (installIdOf), so after a change of the file the app finds no cache, or an
 * older cache. These records keep the known trust root, so that the engine also reports a change
 * after a reload (start.ts prepareEngine). 1 record for each folder, matched with isSameEntry.
 */
const KNOWN_TRUST_ROOTS = 'knownTrustRoots';
/** The maximum number of folders with a known trust root (the oldest goes first). */
const KNOWN_MAX = 20;

interface KnownTrustRoot {
  root: FileSystemDirectoryHandle;
  trustRoot: TrustRoot;
}

async function knownList(): Promise<KnownTrustRoot[]> {
  const l = await idbGet<KnownTrustRoot[]>(KNOWN_TRUST_ROOTS);
  return Array.isArray(l) ? l : [];
}

async function indexOfRoot(l: KnownTrustRoot[], root: FileSystemDirectoryHandle): Promise<number> {
  for (let i = 0; i < l.length; i++) if (await l[i].root.isSameEntry(root).catch(() => false)) return i;
  return -1;
}

/** The known trust root of the folder `root`, or null (first start in this browser for this folder). */
export async function loadKnownTrustRoot(root: FileSystemDirectoryHandle): Promise<TrustRoot | null> {
  try {
    const l = await knownList();
    const i = await indexOfRoot(l, root);
    return i < 0 ? null : l[i].trustRoot;
  } catch {
    return null;
  }
}

/** Stores the known trust root of the folder `root`. It replaces only the record of that folder. */
export async function saveKnownTrustRoot(root: FileSystemDirectoryHandle, trustRoot: TrustRoot): Promise<void> {
  const l = await knownList();
  const i = await indexOfRoot(l, root);
  if (i >= 0) l.splice(i, 1);
  l.push({ root, trustRoot });
  await idbSet(KNOWN_TRUST_ROOTS, l.slice(-KNOWN_MAX));
}

export const clearCache = (rootName: string, keyId: string) => idbDel(cacheId(rootName, keyId));

// ---- Encrypted per-user data (read state of notifications) --------------------------------------

interface UserBox {
  wrapped: { iv: string; wrapped: string };
  box: { iv: string; ct: string };
}

const userId = (rootName: string, keyId: string, name: string) => `user:${rootName}:${keyId}:${name}`;

/** Returns undefined if no record exists. Throws for an IndexedDB or a decryption error. */
export async function loadUserData<T>(u: Unlocked, rootName: string, name: string): Promise<T | undefined> {
  const rec = await idbGet<UserBox>(userId(rootName, u.keyId, name));
  if (!rec) return undefined;
  return await decryptJson<T>(await unwrapAesKey(rec.wrapped, u.cacheKek), rec.box);
}

export async function saveUserData(u: Unlocked, rootName: string, name: string, value: unknown): Promise<void> {
  const key = await generateAesKey(true);
  await idbSet(userId(rootName, u.keyId, name), { wrapped: await wrapAesKey(key, u.cacheKek), box: await encryptJson(key, value) } satisfies UserBox);
}
