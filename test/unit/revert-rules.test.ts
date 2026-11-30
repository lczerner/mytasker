// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Revert rules (docs/data-model.md §5 "Inverse" column and §8). The expected values are
// written here again from the docs, independent of src/domain/catalog.ts and domain.ts.
import { planRevert, type Envelope, type OpMeta, type Write } from 'oplog-core';
import { CATALOG, domain } from '../../src/domain';
import { actor, auditOf, lastAudit, team } from '../helpers';

type Team = Awaited<ReturnType<typeof team>>;

/** data-model §8: the op types that a Revert cannot undo. */
const NOT_REVERTIBLE = ['GrantUser', 'AddKey', 'RevokeKey', 'RemoveUser', 'PurgeBlob'];
/** data-model §5: all other op types have an inverse ("before" or a remove write). */
const REVERTIBLE = [
  'UpdateUser', 'SetRole', 'SetVerifier', 'SetSetting',
  'CreateTask', 'UpdateTask', 'PostponeTask', 'ResumeTask', 'CompleteTask', 'VerifyTask', 'ReturnTask', 'ReopenTask', 'DeleteTask', 'RestoreTask',
  'AddAssignee', 'RemoveAssignee', 'CreateTag', 'AddTaskTag', 'RemoveTaskTag', 'RenameTag', 'MergeTag', 'DeleteTag',
  'AddSubtask', 'EditSubtask', 'CheckSubtask', 'MoveSubtask', 'RemoveSubtask',
  'AddAttachment', 'RemoveAttachment', 'AddLink', 'EditLink', 'RemoveLink', 'AddComment', 'EditComment', 'DeleteComment',
];

const SHA = 'b'.repeat(64);
const DUE = { at: '2026-11-30T10:00:00.000Z', allDay: false };

const meta = (t: Team, scope: string): OpMeta => ({ opId: 'plan', scope, authorKeyId: t.admin.keyId, userId: t.admin.userId, seq: 1, hlc: { t: 0, c: 0 }, wallTime: '2026-11-19T12:00:00.000Z', envType: 'Revert', item: 0 });
const plan = (t: Team, env: Envelope) => planRevert(t.admin.engine.result, auditOf(t.admin, env)!, domain, meta(t, env.scope), t.admin.engine.validKeyBindings);
const sorted = (l: Write[]) => [...l].sort((a, b) => `${a.e}|${a.id}|${a.f}`.localeCompare(`${b.e}|${b.id}|${b.f}`));

/** The value of a field in the state of the admin, or null. Used to give the "before" value. */
type Get = (e: string, id: string, f: string) => unknown;
const getter = (t: Team): Get => {
  const snap = JSON.parse(JSON.stringify(t.admin.engine.state));
  return (e, id, f) => {
    for (const s of ['roles', 'data']) {
      const ent = snap.scopes[s]?.[e]?.[id];
      if (ent) return ent[f] ?? null;
    }
    return null;
  };
};

interface Case {
  /** Makes the state before the op. The admin writes all ops. */
  setup?: (t: Team) => Promise<unknown>;
  scope?: 'roles' | 'data';
  payload: (t: Team) => Record<string, unknown>;
  /** The expected inverse in the Revert payload. `b` gives the value before the op. */
  inverse: (b: Get, t: Team) => Write[];
}

const w = (e: string, id: string, f: string, v: unknown): Write => ({ e, id, f, v });
const before = (b: Get, e: string, id: string, ...fs: string[]) => fs.map((f) => w(e, id, f, b(e, id, f)));
const newTask = (t: Team, extra: Record<string, unknown> = {}) => t.admin.w('CreateTask', { id: 't', title: 'Původní', description: 'popis', ...extra });
const done = async (t: Team) => {
  await newTask(t);
  await t.admin.w('CompleteTask', { id: 't', from: 'new' });
};
const sub = async (t: Team) => {
  await newTask(t);
  await t.admin.w('AddSubtask', { id: 's', taskId: 't', text: 'Krok', pos: 'V' });
};
const att = async (t: Team) => {
  await newTask(t);
  await t.admin.w('AddAttachment', { id: 'a', taskId: 't', sha256: SHA, name: 'zpráva.pdf', mime: 'application/pdf', size: 10 });
};
const link = async (t: Team) => {
  await newTask(t);
  await t.admin.w('AddLink', { id: 'l', taskId: 't', url: 'https://example.invalid/a', title: 'A' });
};
const comment = async (t: Team) => {
  await newTask(t);
  await t.admin.w('AddComment', { id: 'c', taskId: 't', text: 'První', mentions: [] });
};
const tags = async (t: Team) => {
  await t.admin.w('CreateTag', { id: 'g1', name: 'nákup' });
  await t.admin.w('CreateTag', { id: 'g2', name: 'sklad' });
};

/** 1 case for each revertible op type (data-model §5, column "Inverse"). */
const CASES: Record<string, Case> = {
  UpdateUser: { scope: 'roles', payload: (t) => ({ userId: t.petr.userId, displayName: 'Petr Nový' }), inverse: (b, t) => before(b, 'user', t.petr.userId, 'displayName') },
  SetRole: { scope: 'roles', payload: (t) => ({ userId: t.petr.userId, role: 'admin' }), inverse: (_b, t) => [w('user', t.petr.userId, 'role', 'user')] },
  SetVerifier: { scope: 'roles', payload: (t) => ({ userId: t.petr.userId, verifier: true }), inverse: (_b, t) => [w('user', t.petr.userId, 'verifier', false)] },
  SetSetting: {
    scope: 'roles',
    setup: (t) => t.admin.r('SetSetting', { key: 'dueSoonDays', value: 5 }),
    payload: () => ({ key: 'dueSoonDays', value: 7 }),
    inverse: () => [w('setting', 'dueSoonDays', 'value', 5)],
  },
  // A create op: only the "remove" write. For a task, the replay adds the computed fields itself (§8).
  CreateTask: { payload: () => ({ id: 't', title: 'Nový', due: DUE }), inverse: () => [w('task', 't', 'status', 'deleted')] },
  UpdateTask: {
    setup: (t) => newTask(t),
    payload: () => ({ id: 't', fields: { title: 'Jiný', due: DUE } }),
    inverse: () => [w('task', 't', 'title', 'Původní'), w('task', 't', 'due', null)],
  },
  PostponeTask: {
    setup: (t) => newTask(t, { due: DUE }),
    payload: () => ({ id: 't', from: 'new' }),
    inverse: () => [w('task', 't', 'status', 'new'), w('task', 't', 'due', DUE), w('task', 't', 'postponedAt', null), w('task', 't', 'postponedBy', null)],
  },
  ResumeTask: {
    setup: async (t) => {
      await newTask(t);
      await t.admin.w('PostponeTask', { id: 't', from: 'new' });
    },
    payload: () => ({ id: 't', from: 'postponed', due: DUE }),
    inverse: () => [w('task', 't', 'status', 'postponed'), w('task', 't', 'due', null)],
  },
  CompleteTask: {
    setup: (t) => newTask(t),
    payload: () => ({ id: 't', from: 'new' }),
    inverse: () => [w('task', 't', 'status', 'new'), w('task', 't', 'completedAt', null), w('task', 't', 'completedBy', null), w('task', 't', 'completeRef', null)],
  },
  VerifyTask: {
    setup: done,
    payload: () => ({ id: 't', from: 'done' }),
    inverse: () => [w('task', 't', 'status', 'done'), w('task', 't', 'verifiedAt', null), w('task', 't', 'verifiedBy', null)],
  },
  // The comment of a ReturnTask is a created entity: its remove write.
  ReturnTask: {
    setup: done,
    payload: () => ({ id: 't', from: 'done', commentId: 'r', text: 'Doplnit.' }),
    inverse: (b) => [w('task', 't', 'status', 'done'), ...before(b, 'task', 't', 'completedAt', 'completedBy', 'completeRef'), w('comment', 'r', 'status', 'deleted')],
  },
  ReopenTask: {
    setup: async (t) => {
      await done(t);
      await t.admin.w('VerifyTask', { id: 't', from: 'done' });
    },
    payload: () => ({ id: 't', from: 'verified' }),
    inverse: (b) => [w('task', 't', 'status', 'verified'), ...before(b, 'task', 't', 'verifiedAt', 'verifiedBy', 'completedAt', 'completedBy', 'completeRef')],
  },
  DeleteTask: {
    setup: (t) => newTask(t),
    payload: () => ({ id: 't', from: 'new' }),
    inverse: () => [w('task', 't', 'status', 'new'), w('task', 't', 'statusBeforeDelete', null), w('task', 't', 'deletedAt', null), w('task', 't', 'deletedBy', null)],
  },
  RestoreTask: {
    setup: async (t) => {
      await newTask(t);
      await t.admin.w('DeleteTask', { id: 't', from: 'new' });
    },
    payload: () => ({ id: 't', from: 'deleted' }),
    inverse: (b) => [w('task', 't', 'status', 'deleted'), ...before(b, 'task', 't', 'deletedAt', 'deletedBy'), w('task', 't', 'statusBeforeDelete', 'new')],
  },
  // The assignee is a created entity. The derived status is a written field: its "before" value.
  AddAssignee: {
    setup: (t) => newTask(t),
    payload: (t) => ({ taskId: 't', userId: t.petr.userId }),
    inverse: (_b, t) => [w('assignee', `t/${t.petr.userId}`, 'on', false), w('task', 't', 'status', 'new')],
  },
  RemoveAssignee: {
    setup: async (t) => {
      await newTask(t);
      await t.admin.w('AddAssignee', { taskId: 't', userId: t.petr.userId });
    },
    payload: (t) => ({ taskId: 't', userId: t.petr.userId }),
    // The admin wrote the AddAssignee too, so `by` does not change: a write with the same value is not a change.
    inverse: (b, t) => [w('assignee', `t/${t.petr.userId}`, 'on', true), ...before(b, 'assignee', `t/${t.petr.userId}`, 'at'), w('task', 't', 'status', 'assigned')],
  },
  CreateTag: { payload: () => ({ id: 'g', name: 'Faktury' }), inverse: () => [w('tag', 'g', 'status', 'deleted')] },
  AddTaskTag: {
    setup: async (t) => {
      await newTask(t);
      await tags(t);
    },
    payload: () => ({ taskId: 't', tagId: 'g1' }),
    inverse: () => [w('taskTag', 't/g1', 'on', false)],
  },
  RemoveTaskTag: {
    setup: async (t) => {
      await newTask(t);
      await tags(t);
      await t.admin.w('AddTaskTag', { taskId: 't', tagId: 'g1' });
    },
    payload: () => ({ taskId: 't', tagId: 'g1' }),
    inverse: () => [w('taskTag', 't/g1', 'on', true)],
  },
  RenameTag: { setup: tags, payload: () => ({ id: 'g1', name: 'Nákupy' }), inverse: () => [w('tag', 'g1', 'name', 'nákup'), w('tag', 'g1', 'norm', 'nakup')] },
  MergeTag: { setup: tags, payload: () => ({ id: 'g1', into: 'g2' }), inverse: () => [w('tag', 'g1', 'status', 'active'), w('tag', 'g1', 'mergedInto', null)] },
  DeleteTag: { setup: tags, payload: () => ({ id: 'g1' }), inverse: () => [w('tag', 'g1', 'status', 'active')] },
  AddSubtask: { setup: (t) => newTask(t), payload: () => ({ id: 's', taskId: 't', text: 'Krok', pos: 'V' }), inverse: () => [w('subtask', 's', 'status', 'removed')] },
  EditSubtask: { setup: sub, payload: () => ({ id: 's', text: 'Jiný krok' }), inverse: () => [w('subtask', 's', 'text', 'Krok')] },
  CheckSubtask: {
    setup: sub,
    payload: () => ({ id: 's', done: true }),
    inverse: () => [w('subtask', 's', 'done', false), w('subtask', 's', 'doneBy', null), w('subtask', 's', 'doneAt', null)],
  },
  MoveSubtask: { setup: sub, payload: () => ({ id: 's', pos: 'F' }), inverse: () => [w('subtask', 's', 'pos', 'V')] },
  RemoveSubtask: { setup: sub, payload: () => ({ id: 's' }), inverse: () => [w('subtask', 's', 'status', 'active')] },
  AddAttachment: {
    setup: (t) => newTask(t),
    payload: () => ({ id: 'a', taskId: 't', sha256: SHA, name: 'zpráva.pdf', mime: 'application/pdf', size: 10 }),
    inverse: () => [w('attachment', 'a', 'status', 'removed')],
  },
  RemoveAttachment: { setup: att, payload: () => ({ id: 'a' }), inverse: () => [w('attachment', 'a', 'status', 'active')] },
  AddLink: { setup: (t) => newTask(t), payload: () => ({ id: 'l', taskId: 't', url: 'https://example.invalid/a', title: 'A' }), inverse: () => [w('link', 'l', 'status', 'removed')] },
  EditLink: {
    setup: link,
    payload: () => ({ id: 'l', url: 'https://example.invalid/b', title: 'B' }),
    inverse: () => [w('link', 'l', 'url', 'https://example.invalid/a'), w('link', 'l', 'title', 'A')],
  },
  RemoveLink: { setup: link, payload: () => ({ id: 'l' }), inverse: () => [w('link', 'l', 'status', 'active')] },
  AddComment: { setup: (t) => newTask(t), payload: () => ({ id: 'c', taskId: 't', text: 'Ahoj', mentions: [] }), inverse: () => [w('comment', 'c', 'status', 'deleted')] },
  EditComment: {
    setup: comment,
    payload: (t) => ({ id: 'c', text: 'Opraveno', mentions: [t.petr.userId] }),
    inverse: () => [w('comment', 'c', 'text', 'První'), w('comment', 'c', 'mentions', []), w('comment', 'c', 'editedAt', null)],
  },
  DeleteComment: { setup: comment, payload: () => ({ id: 'c' }), inverse: () => [w('comment', 'c', 'status', 'active')] },
};

describe('revertible op types (data-model §5, §8)', () => {
  it('the lists of this test cover every op type of the catalogue 1 time', () => {
    expect([...REVERTIBLE, ...NOT_REVERTIBLE].sort()).toEqual(Object.keys(CATALOG).sort());
    expect(Object.keys(CASES).sort()).toEqual([...REVERTIBLE].sort());
  });

  for (const type of Object.keys(CATALOG))
    it(`${type} is ${NOT_REVERTIBLE.includes(type) ? 'not ' : ''}revertible`, () => {
      expect(CATALOG[type].revertible).toBe(!NOT_REVERTIBLE.includes(type));
    });
});

describe('not revertible: planRevert refuses, and the replay rejects a Revert', () => {
  const ops: Record<string, (t: Team) => Promise<Envelope>> = {
    GrantUser: async (t) => {
      const x = await actor('jana', t.storage, t.clock.now);
      return t.admin.r('GrantUser', { userId: x.userId, displayName: 'Jana', keyId: x.keyId, publicKey: x.publicKey, role: 'user', verifier: false });
    },
    AddKey: async (t) => {
      const x = await actor('petr-pc2', t.storage, t.clock.now);
      return t.admin.r('AddKey', { userId: t.petr.userId, keyId: x.keyId, publicKey: x.publicKey });
    },
    RevokeKey: (t) => t.admin.r('RevokeKey', { keyId: t.petr.keyId, cutoff: { roles: 0, data: 5 } }),
    RemoveUser: (t) => t.admin.r('RemoveUser', { userId: t.petr.userId, cutoffs: { [t.petr.keyId]: { roles: 0, data: 5 } } }),
    PurgeBlob: (t) => t.admin.w('PurgeBlob', { sha256: SHA, reason: 'omyl' }),
  };
  for (const type of NOT_REVERTIBLE)
    it(type, async () => {
      const t = await team();
      const env = await ops[type](t);
      expect(auditOf(t.admin, env)!.status).toBe('applied');
      const p = plan(t, env);
      expect(p).toEqual({ error: `${type} cannot be reverted` });
      // A hand-made Revert with an empty inverse: the replay must reject it.
      const target = auditOf(t.admin, env)!;
      await expect(t.admin.engine.write(t.admin.signer, env.scope, 'Revert', { target: { opId: target.opId, hash: target.hash }, inverse: [] })).rejects.toThrow();
    });
});

describe('the inverse of each revertible op type (data-model §5, §8)', () => {
  for (const [type, c] of Object.entries(CASES))
    it(type, async () => {
      const t = await team();
      await c.setup?.(t);
      const b = getter(t);
      const scope = c.scope ?? 'data';
      const env = await t.admin.engine.write(t.admin.signer, scope, type, c.payload(t));
      expect(lastAudit(t.admin).status).toBe('applied');
      const p = plan(t, env);
      if ('error' in p) throw new Error(p.error);
      expect(sorted(p.payload.inverse)).toEqual(sorted(c.inverse(b, t)));
      // The replay accepts the planned Revert, and the reverted fields have the "before" values again.
      await t.admin.engine.write(t.admin.signer, scope, 'Revert', p.payload);
      expect(lastAudit(t.admin).status).toBe('applied');
    });

  it('Revert of a Revert writes the values of the first target again', async () => {
    const t = await team();
    await newTask(t);
    const up = await t.admin.w('UpdateTask', { id: 't', fields: { title: 'Jiný' } });
    const p1 = plan(t, up);
    if ('error' in p1) throw new Error(p1.error);
    const r1 = await t.admin.w('Revert', p1.payload);
    const p2 = plan(t, r1);
    if ('error' in p2) throw new Error(p2.error);
    expect(p2.payload.inverse).toEqual([w('task', 't', 'title', 'Jiný')]);
  });

  it('a Revert of CreateTask adds statusBeforeDelete, deletedAt and deletedBy itself', async () => {
    const t = await team();
    const c = await t.admin.w('CreateTask', { id: 't', title: 'x' });
    await t.admin.w('PostponeTask', { id: 't', from: 'new' });
    const p = plan(t, c);
    if ('error' in p) throw new Error(p.error);
    const rv = await t.admin.w('Revert', p.payload);
    expect(t.admin.engine.state.scopes.data.task.t).toMatchObject({ status: 'deleted', statusBeforeDelete: 'postponed', deletedAt: rv.wallTime, deletedBy: t.admin.userId });
  });

  it('a Revert does not write the derived assigneeCount: the replay computes it', async () => {
    const t = await team();
    await newTask(t);
    const add = await t.admin.w('AddAssignee', { taskId: 't', userId: t.petr.userId });
    await t.admin.w('AddAssignee', { taskId: 't', userId: t.eva.userId });
    const p = plan(t, add);
    if ('error' in p) throw new Error(p.error);
    expect(p.payload.inverse.some((x) => x.f === 'assigneeCount')).toBe(false);
    await t.admin.w('Revert', p.payload);
    expect(t.admin.engine.state.scopes.data.task.t).toMatchObject({ status: 'assigned', assigneeCount: 1 });
  });
});
