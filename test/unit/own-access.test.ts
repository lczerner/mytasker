// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// The own access of the app user (revoked key, removed user). All data is synthetic.
import type { TrustRoot } from 'oplog-core';
import { ownAccess } from '../../src/domain/state';
import { actor, team } from '../helpers';

describe('ownAccess', () => {
  it('is active for a normal user, a verifier and the root admin', async () => {
    const { admin, petr, vera } = await team();
    expect(ownAccess(petr.engine.state, petr.keyId)).toBe('active');
    expect(ownAccess(vera.engine.state, vera.keyId)).toBe('active');
    expect(ownAccess(admin.engine.state, admin.keyId, admin.engine.knownTrustRoot)).toBe('active');
  });

  it('is active for an admin that is not a root admin', async () => {
    const { admin, petr, sync } = await team();
    await admin.r('SetRole', { userId: petr.userId, role: 'admin' });
    await sync();
    expect(ownAccess(petr.engine.state, petr.keyId)).toBe('active');
  });

  it('is keyRevoked after RevokeKey, also for an admin; the other users stay active', async () => {
    const { admin, petr, eva, sync } = await team();
    await admin.r('SetRole', { userId: petr.userId, role: 'admin' });
    await admin.r('RevokeKey', { keyId: petr.keyId, cutoff: { roles: 0, data: 0 } });
    await sync();
    expect(ownAccess(petr.engine.state, petr.keyId)).toBe('keyRevoked');
    expect(ownAccess(eva.engine.state, eva.keyId)).toBe('active');
  });

  it('is active for a new key of a user whose old key is revoked', async () => {
    const { storage, clock, admin, petr, sync } = await team();
    await admin.r('RevokeKey', { keyId: petr.keyId, cutoff: { roles: 0, data: 0 } });
    const laptop = await actor('petr-laptop', storage, clock.now);
    await admin.r('AddKey', { userId: petr.userId, keyId: laptop.keyId, publicKey: laptop.publicKey });
    await sync();
    await laptop.engine.scan();
    expect(ownAccess(laptop.engine.state, laptop.keyId)).toBe('active');
    expect(ownAccess(laptop.engine.state, petr.keyId)).toBe('keyRevoked');
  });

  it('is userRemoved after RemoveUser (before keyRevoked)', async () => {
    const { admin, eva, sync } = await team();
    await admin.r('RemoveUser', { userId: eva.userId, cutoffs: { [eva.keyId]: { roles: 0, data: 0 } } });
    await sync();
    expect(ownAccess(eva.engine.state, eva.keyId)).toBe('userRemoved');
  });

  it('is keyRevoked for a root key with cutoffs in the trust root', async () => {
    const { admin } = await team();
    const tr = admin.engine.knownTrustRoot as TrustRoot;
    const cut: TrustRoot = { ...tr, roots: tr.roots.map((r) => ({ ...r, cutoffs: { roles: 0, data: 0 } })) };
    expect(ownAccess(admin.engine.state, admin.keyId, cut)).toBe('keyRevoked');
  });

  it('is keyRevoked for a key that the state does not know', async () => {
    const { petr } = await team();
    expect(ownAccess(petr.engine.state, 'kxxxxxxxxxxxxxxxxxxxxxxxx')).toBe('keyRevoked');
  });
});
