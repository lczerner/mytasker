// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Minimal IndexedDB key-value store. All file:// pages share 1 origin, so
// store only data that is encrypted or not secret (see ADR 0006).
const DB = 'mytasker';
const STORE = 'kv';

let conn: Promise<IDBDatabase> | null = null;

/** 1 connection for the page (opened on first use). */
function open(): Promise<IDBDatabase> {
  conn ??= openDb().catch((e) => {
    conn = null;
    throw e;
  });
  return conn;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => {
      // Another tab deletes the database (deleteDb): close, so that the delete is not blocked.
      r.result.onversionchange = () => {
        r.result.close();
        conn = null;
      };
      res(r.result);
    };
    r.onerror = () => rej(r.error);
  });
}

export async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await open();
  return new Promise((res, rej) => {
    const q = db.transaction(STORE).objectStore(STORE).get(key);
    q.onsuccess = () => res(q.result as T | undefined);
    q.onerror = () => rej(q.error);
  });
}

export async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, 'readwrite');
    t.objectStore(STORE).put(value, key);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
}

export async function idbDel(key: string): Promise<void> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, 'readwrite');
    t.objectStore(STORE).delete(key);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
}

/**
 * Deletes the database: all data of this app in this browser (the folder handle, the cache, the
 * read notifications). The copy of the master key file is in the shared database of all apps, and
 * it stays. Call it before any other access in this page. Open connections in other tabs close on
 * the versionchange event.
 */
export function deleteDb(): Promise<void> {
  return new Promise((res, rej) => {
    const r = indexedDB.deleteDatabase(DB);
    r.onsuccess = () => res();
    r.onerror = () => rej(r.error);
  });
}

// ---- Shared key database -------------------------------------------------------------------
// All apps on oplog-core store the copy of the master key file in 1 database (ADR 0016). The user
// then selects the file 1 time in this browser profile. The file is encrypted with the passphrase.
// Do not change these names: other apps use them too.
const KEY_DB = 'oplog-keys';
const KEY_STORE = 'kv';
const MASTER_KEY = 'masterKeyFile';

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(KEY_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(KEY_STORE);
    r.onsuccess = () => {
      r.result.onversionchange = () => r.result.close();
      res(r.result);
    };
    r.onerror = () => rej(r.error);
  });
}

/** The stored copy of the master key file (not checked), or undefined. */
export async function sharedKeyGet(): Promise<unknown> {
  const db = await openKeyDb();
  try {
    return await new Promise((res, rej) => {
      const q = db.transaction(KEY_STORE).objectStore(KEY_STORE).get(MASTER_KEY);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
  } finally {
    db.close();
  }
}

/** Stores the copy of the master key file for all apps of this browser profile. */
export async function sharedKeySet(value: unknown): Promise<void> {
  const db = await openKeyDb();
  try {
    await new Promise<void>((res, rej) => {
      const t = db.transaction(KEY_STORE, 'readwrite');
      t.objectStore(KEY_STORE).put(value, MASTER_KEY);
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    });
  } finally {
    db.close();
  }
}
