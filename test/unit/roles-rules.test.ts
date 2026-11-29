// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Rules of the roles scope: users, keys, cutoffs, settings (docs/data-model.md §3, §5.1, §6.2, §7).
// The expected values are written here again from the docs, independent of src/domain.
import { makeCtx, NO_KEY_BINDINGS, type State } from 'oplog-core';
import { authorize, CATALOG, DEFAULT_SETTINGS, settingsOf } from '../../src/domain';
import { actor, auditOf, lastAudit, rawOp, task, team } from '../helpers';

/** data-model §6: op types that need the admin role. */
const ADMIN_ONLY = ['GrantUser', 'UpdateUser', 'SetRole', 'SetVerifier', 'AddKey', 'RevokeKey', 'RemoveUser', 'SetSetting', 'ReopenTask', 'RestoreTask', 'RenameTag', 'MergeTag', 'DeleteTag', 'PurgeBlob', 'Revert'];
/** data-model §6: op types that need the verifier flag (or the admin role). */
const VERIFIER_ONLY = ['VerifyTask', 'ReturnTask'];
/** data-model §6: op types that a user can do only on an own task or an own comment. */
const OWN_ONLY = ['DeleteTask', 'EditComment', 'DeleteComment'];

/** A state where u1 has the given role and flag, but the status `removed`. */
function removedState(role: 'admin' | 'user', verifier: boolean): State {
  return {
    scopes: {
      roles: { user: { u1: { id: 'u1', status: 'removed', role, verifier }, u2: { id: 'u2', status: 'active', role: 'user', verifier: false } } },
      data: {
        task: { mine: { id: 'mine', createdBy: 'u1' }, other: { id: 'other', createdBy: 'u2' } },
        comment: { mine: { id: 'mine', createdBy: 'u1' }, other: { id: 'other', createdBy: 'u2' } },
      },
    },
  };
}
const ctxOf = (s: State) => makeCtx(s, { opId: 'x', scope: 'data', authorKeyId: 'k', userId: 'u1', seq: 1, hlc: { t: 1, c: 0 }, wallTime: '', envType: 'x', item: 0 }, NO_KEY_BINDINGS);

describe('a removed admin or verifier has only the rights of a normal user (data-model §6.2)', () => {
  for (const [label, role, verifier] of [['removed admin', 'admin', false], ['removed verifier', 'user', true], ['removed admin and verifier', 'admin', true]] as const)
    for (const type of [...Object.keys(CATALOG), 'Revert'])
      it(`${label}: ${type}`, () => {
        const ctx = ctxOf(removedState(role, verifier));
        const can = (id: string) => authorize({ type, payload: { id } }, ctx).ok;
        if (ADMIN_ONLY.includes(type) || VERIFIER_ONLY.includes(type)) expect(can('mine')).toBe(false);
        else if (OWN_ONLY.includes(type)) expect([can('mine'), can('other')]).toEqual([true, false]);
        else expect(can('mine')).toBe(true);
      });

  it('in the replay: ops of a removed admin at or below the cutoff have only user rights', async () => {
    const { storage, clock, admin, petr, sync } = await team();
    const ada = await actor('ada', storage, clock.now);
    await admin.r('GrantUser', { userId: ada.userId, displayName: 'Ada', keyId: ada.keyId, publicKey: ada.publicKey, role: 'admin', verifier: true });
    await petr.w('CreateTask', { id: 't1', title: 'Petrův' });
    await petr.w('CompleteTask', { id: 't1', from: 'new' });
    await sync();
    // A high cutoff: the later ops of ada stay valid, so only the rights decide.
    await admin.r('RemoveUser', { userId: ada.userId, cutoffs: { [ada.keyId]: { roles: 100, data: 100 } } });
    const t = clock.now();
    await rawOp(storage, ada, 'data', 'VerifyTask', { id: 't1', from: 'done' }, { t, c: 0 });
    await rawOp(storage, ada, 'data', 'DeleteTask', { id: 't1', from: 'done' }, { t, c: 1 });
    await rawOp(storage, ada, 'roles', 'SetRole', { userId: petr.userId, role: 'admin' }, { t, c: 2 });
    await rawOp(storage, ada, 'data', 'CreateTask', { id: 't2', title: 'Adin' }, { t, c: 3 });
    await admin.engine.scan('full');
    const st = (type: string) => admin.engine.audit.find((a) => a.authorKeyId === ada.keyId && a.type === type)!.status;
    expect([st('VerifyTask'), st('DeleteTask'), st('SetRole')]).toEqual(['rejected', 'rejected', 'rejected']);
    expect(admin.engine.issues.filter((i) => i.kind === 'unauthorized' && i.authorKeyId === ada.keyId)).toHaveLength(3);
    expect(st('CreateTask')).toBe('applied');
    expect(task(admin, 't1')!.status).toBe('done');
    expect(admin.engine.state.scopes.roles.user[petr.userId].role).toBe('user');
  });

  it('in the replay: a removed user loses all rights for ops above the cutoff', async () => {
    const { storage, clock, admin, petr, sync } = await team();
    await petr.w('CreateTask', { id: 't1', title: 'Petrův' });
    await sync();
    await admin.r('RemoveUser', { userId: petr.userId, cutoffs: { [petr.keyId]: { roles: 0, data: 1 } } });
    const t = clock.now();
    const types: [string, Record<string, unknown>][] = [
      ['CreateTask', { id: 't2', title: 'x' }],
      ['UpdateTask', { id: 't1', fields: { title: 'y' } }],
      ['AddComment', { id: 'c1', taskId: 't1', text: 'z', mentions: [] }],
      ['DeleteTask', { id: 't1', from: 'new' }],
    ];
    for (let i = 0; i < types.length; i++) await rawOp(storage, petr, 'data', types[i][0], types[i][1], { t, c: i });
    await admin.engine.scan('full');
    const later = admin.engine.audit.filter((a) => a.authorKeyId === petr.keyId && a.seq > 1);
    expect(later.map((a) => a.status)).toEqual(['rejected', 'rejected', 'rejected', 'rejected']);
    expect(task(admin, 't1')).toMatchObject({ title: 'Petrův', status: 'new' });
  });
});

describe('users and keys (data-model §3, §5.1)', () => {
  it('UpdateUser changes the name', async () => {
    const { admin, petr } = await team();
    await admin.r('UpdateUser', { userId: petr.userId, displayName: 'Petr Nový' });
    expect(admin.engine.state.scopes.roles.user[petr.userId].displayName).toBe('Petr Nový');
  });

  it('GrantUser makes an active user with the given role and verifier flag, and the key', async () => {
    const { storage, clock, admin } = await team();
    const x = await actor('jana', storage, clock.now);
    await admin.r('GrantUser', { userId: x.userId, displayName: 'Jana', keyId: x.keyId, publicKey: x.publicKey, role: 'admin', verifier: true });
    expect(admin.engine.state.scopes.roles.user[x.userId]).toMatchObject({ displayName: 'Jana', role: 'admin', verifier: true, status: 'active' });
    expect(admin.engine.state.scopes.roles.key[x.keyId]).toMatchObject({ userId: x.userId, publicKey: x.publicKey, cutoff: null });
  });

  it('a GrantUser with a key ID that exists already is superseded; the key stays with its user', async () => {
    const { admin, petr } = await team();
    await admin.r('GrantUser', { userId: 'u-other', displayName: 'Jiný', keyId: petr.keyId, publicKey: petr.publicKey, role: 'admin', verifier: false });
    expect(lastAudit(admin).status).toBe('superseded');
    expect(admin.engine.state.scopes.roles.user['u-other']).toBeUndefined();
    expect(admin.engine.state.scopes.roles.key[petr.keyId].userId).toBe(petr.userId);
  });

  it('an AddKey with a key ID that exists already is superseded; the key stays with its user', async () => {
    const { admin, petr, eva } = await team();
    await admin.r('AddKey', { userId: petr.userId, keyId: eva.keyId, publicKey: eva.publicKey });
    expect(lastAudit(admin).status).toBe('superseded');
    expect(admin.engine.state.scopes.roles.key[eva.keyId].userId).toBe(eva.userId);
  });

  it('SetRole, SetVerifier and RemoveUser on a removed user are superseded', async () => {
    const { admin, petr } = await team();
    await admin.r('RemoveUser', { userId: petr.userId, cutoffs: { [petr.keyId]: { roles: 0, data: 0 } } });
    for (const [type, p] of [
      ['SetRole', { userId: petr.userId, role: 'admin' }],
      ['SetVerifier', { userId: petr.userId, verifier: true }],
      ['RemoveUser', { userId: petr.userId, cutoffs: { [petr.keyId]: { roles: 0, data: 0 } } }],
    ] as const) {
      await admin.r(type, p);
      expect(lastAudit(admin).status).toBe('superseded');
    }
    expect(admin.engine.state.scopes.roles.user[petr.userId]).toMatchObject({ status: 'removed', role: 'user', verifier: false });
  });

  it('RemoveUser sets the status removed and revokes the key', async () => {
    const { admin, petr } = await team();
    await admin.r('RemoveUser', { userId: petr.userId, cutoffs: { [petr.keyId]: { roles: 0, data: 3 } } });
    expect(admin.engine.state.scopes.roles.user[petr.userId].status).toBe('removed');
    expect(admin.engine.state.scopes.roles.key[petr.keyId].cutoff).toEqual({ roles: 0, data: 3 });
  });

  it('the lowest cutoff of a key applies in each scope (data-model §6.2 step 4)', async () => {
    const { admin, petr } = await team();
    await admin.r('RevokeKey', { keyId: petr.keyId, cutoff: { roles: 2, data: 5 } });
    await admin.r('RevokeKey', { keyId: petr.keyId, cutoff: { roles: 1, data: 9 } });
    expect(admin.engine.state.scopes.roles.key[petr.keyId].cutoff).toEqual({ roles: 1, data: 5 });
    await admin.r('RemoveUser', { userId: petr.userId, cutoffs: { [petr.keyId]: { roles: 4, data: 3 } } });
    expect(admin.engine.state.scopes.roles.key[petr.keyId].cutoff).toEqual({ roles: 1, data: 3 });
  });

  it('a negative cutoff is an invalid payload', async () => {
    const { admin, petr } = await team();
    await expect(admin.r('RevokeKey', { keyId: petr.keyId, cutoff: { roles: -1, data: 0 } })).rejects.toThrow('cutoff');
    await expect(admin.r('RevokeKey', { keyId: petr.keyId, cutoff: { roles: 0, data: -1 } })).rejects.toThrow('cutoff');
  });

  it('the trust root user is an active root admin', async () => {
    const { admin } = await team();
    expect(admin.engine.state.scopes.roles.user[admin.userId]).toMatchObject({ role: 'admin', status: 'active', root: true });
    expect(admin.engine.state.scopes.roles.key[admin.keyId]).toMatchObject({ userId: admin.userId, root: true });
  });
});

describe('settings (data-model §7)', () => {
  /** Valid range of each integer setting, from the docs. */
  const RANGES: Record<string, [number, number]> = { dueSoonDays: [0, 30], pollSeconds: [5, 600], maxAttachmentMB: [1, 250] };

  it('defaults', () => {
    expect(settingsOf({ scopes: { roles: {}, data: {} } })).toEqual({ dueSoonDays: 2, pollSeconds: 15, maxAttachmentMB: 25, defaultTags: [] });
    expect(DEFAULT_SETTINGS).toEqual({ dueSoonDays: 2, pollSeconds: 15, maxAttachmentMB: 25, defaultTags: [] });
  });

  it('each integer setting accepts its limits and refuses the values outside', async () => {
    const { admin } = await team();
    for (const [key, [min, max]] of Object.entries(RANGES)) {
      for (const value of [min, max]) {
        await admin.r('SetSetting', { key, value });
        expect(admin.engine.state.scopes.roles.setting[key].value).toBe(value);
      }
      for (const value of [min - 1, max + 1, min + 0.5, String(min)]) await expect(admin.r('SetSetting', { key, value })).rejects.toThrow('value');
    }
  });

  it('defaultTags is a list of tag IDs', async () => {
    const { admin } = await team();
    await admin.r('SetSetting', { key: 'defaultTags', value: ['g1', 'g2'] });
    expect(admin.engine.state.scopes.roles.setting.defaultTags.value).toEqual(['g1', 'g2']);
    for (const value of ['g1', 5, [1], [''], null]) await expect(admin.r('SetSetting', { key: 'defaultTags', value })).rejects.toThrow('value');
  });

  it('the attachment limit: a size equal to the limit applies, 1 byte more is superseded (1 MB = 1 048 576 bytes)', async () => {
    const { admin } = await team();
    await admin.r('SetSetting', { key: 'maxAttachmentMB', value: 1 });
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    const att = (id: string, size: number) => ({ id, taskId: 't1', sha256: 'c'.repeat(64), name: 'a.pdf', mime: 'application/pdf', size });
    await admin.w('AddAttachment', att('a1', 1024 * 1024));
    expect(lastAudit(admin).status).toBe('applied');
    const big = await admin.w('AddAttachment', att('a2', 1024 * 1024 + 1));
    expect(auditOf(admin, big)).toMatchObject({ status: 'superseded', reason: 'the file is larger than the limit' });
  });
});
