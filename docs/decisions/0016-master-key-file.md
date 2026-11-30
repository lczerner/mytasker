# 0016. One master key file for all apps, with a derived key for each app

- Status: accepted (owner, 2026-11-30, Q-30 to Q-34)
- Date: 2026-11-30
- Replaces: the key file of ADR 0006 (decision 1, and the cache key of decision 2). The other parts of ADR 0006 stay.

## Context

The owner uses more than 1 app on `oplog-core` (this app and `system-vzdelavani`), and plans more. Each app had its own key file (`format: "mytasker-key"`, `"system-vzdelavani-key"`). `unwrapSigningKey()` refuses the key file of another app. A user with 10 apps needs 10 key files and 10 passphrases. This is not usable.

The same key must not sign ops in 2 apps. The signed bytes are the canonical JSON of the envelope without `sig`, and the envelope does not identify the app. An op of app A then has a valid signature in app B. Some op types have the same name in both apps (`AddKey`, `RevokeKey`, `SetSetting`, `UpdateUser`, `Batch`, `Revert`).

A test in Chromium 158 (2026-11-30, a probe outside the repository) showed this:

1. An Ed25519 seed in a PKCS#8 wrapper imports as a correct Ed25519 key (RFC 8032 test vector 1). The key can be non-extractable.
2. HKDF-SHA256 in Chromium gives the same bytes as HKDF in Node `crypto`.
3. WebCrypto refuses an extractable HKDF key. `wrapKey` thus cannot wrap the master secret. `encrypt` of the raw bytes works, and `unwrapKey('raw', …, 'HKDF', false, …)` gives a non-extractable HKDF key.
4. All `file://` pages share 1 storage origin (as in ADR 0006). A page in another folder reads the master key file from a shared IndexedDB database. After a browser restart, the file is still there.
5. WebCrypto cannot give the public key of a non-extractable private key. The seed must be imported 1 time as extractable to read the public key.

## Decision

1. **Master key file.** 1 file for each user, for all apps (`oplog-core`: `createMasterKeyFile`, `unlockMaster`):
   ```json
   { "format": "oplog-master-key", "v": 1, "displayName": "…", "createdAt": "…",
     "kdf": { "name": "PBKDF2", "hash": "SHA-256", "iterations": 600000, "salt": "…" },
     "wrap": { "name": "AES-GCM", "iv": "…" }, "wrappedMaster": "…" }
   ```
   `wrappedMaster` is AES-256-GCM of 32 random bytes (the master secret). The additional data of AES-GCM is the JCS of the other fields, so a changed name or a changed time makes the unlock fail. The key comes from the passphrase (PBKDF2-SHA256), as in ADR 0006. The suggested file name is `<name>.oplogkey.json`.
2. **App key.** `seed = HKDF-SHA256(master, salt = "oplog-core master v1", info = "oplog-core key v1" + 0x00 + appId)`, 32 bytes (`deriveAppKey`). The seed in a PKCS#8 wrapper is the Ed25519 private key of the app. Each app has a different `keyId`, so the op format does not change.
3. **Local data key of the app.** `HKDF-SHA256(master, same salt, info = "oplog-core cache v1" + 0x00 + appId)` gives an AES-256-GCM key (`deriveCacheKek`). It wraps the random keys of the encrypted cache and of the encrypted per-user data (ADR 0006, decision 2, and ADR 0013). The data of 1 app does not use the key of another app.
4. **`appId`** of this app: `mytasker` (Q-30). It must never change, because a new `appId` gives new keys to all users.
5. **1 key for each app.** 2 installations (shared folders) of this app use the same key (Q-32), as before.
6. **Stored copy.** The app stores the master key file in the shared IndexedDB database `oplog-keys`, key `masterKeyFile` (Q-31). The user selects or creates the file 1 time in this browser profile. After that, every app finds it and asks only for the passphrase. The app replaces the stored copy only after the user saved a new key file, or after the unlock of an opened file. **Použít jiný klíč** does not delete the copy, because other apps use it. The reset of the browser data deletes only the database `mytasker`.
7. **Key ID before the unlock.** The key ID of this app comes from the master secret, so it is not known before the first unlock. The app keeps it (not secret) in its own database under `appKeyId:<wrappedMaster>`, so that the unlock screen can show the fingerprint.
8. **A new installation with the stored key.** If the folder has no trust root and the browser has a key file, the app offers **Vytvořit instalaci s tímto klíčem**. The user then needs no new key.
9. **Memory.** At unlock, the master secret goes directly into a non-extractable HKDF `CryptoKey`. It never enters JS memory. The seed of an app key is in JS memory for a short time, and `oplog-core` then fills it with zeros. The signing key and the local data key are non-extractable.
10. **No migration** (owner, 2026-11-30). The old key file format stops working. Users create a master key file and ask for access again.
11. **Passphrase.** The minimum of 12 characters stays (Q-33).

## Consequences

- 1 file and 1 passphrase for all apps of the user.
- The apps stay separate: a signature of 1 app is not a valid signature in another app, because the keys are different.
- 1 passphrase now protects the keys of all apps. Each app that unlocks the master key can derive the keys of all apps. If an attacker controls 1 app at run time (for example with a replaced `index.html`), the attacker gets the keys of the user in all apps.
- Any local HTML page can read the encrypted master key file from the shared IndexedDB (as before with the key file). A strong passphrase is thus more important.
- If a master key file or its passphrase is lost or stolen, the admin of each app must revoke the key of that app and approve the new key.
- A wrong `appId` or a wrong derivation constant changes all keys. Known-answer tests in `oplog-core` protect the constants and the file format.
