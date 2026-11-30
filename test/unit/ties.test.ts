// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Ops of different authors with the same HLC (docs/data-model.md §4: total order
// (hlc.t, hlc.c, authorKeyId, seq, scope)). The author key decides a tie.
import { canonicalize, Engine, replay } from 'oplog-core';
import { domain } from '../../src/domain';
import { fakeClock, rawOp, team } from '../helpers';

describe('ops with the same HLC on different authors', () => {
  async function tie() {
    const t = await team();
    await t.admin.w('CreateTask', { id: 't1', title: 'Původní' });
    await t.admin.w('AddAssignee', { taskId: 't1', userId: t.petr.userId });
    await t.sync();
    const hlc = { t: t.clock.now() + 60_000, c: 3 };
    // petr and eva write at the same HLC. The key ID with the lower value sorts first.
    const [first, second] = [t.petr, t.eva].sort((a, b) => (a.keyId < b.keyId ? -1 : 1));
    return { ...t, hlc, first, second };
  }

  const fresh = async (t: Awaited<ReturnType<typeof tie>>) => {
    const e = new Engine(t.storage, domain, { now: fakeClock(Date.parse('2026-11-19T09:00:00Z')).now });
    await e.scan('full');
    return e;
  };

  it('last writer wins: the op of the higher key ID wins the field', async () => {
    const t = await tie();
    await rawOp(t.storage, t.first, 'data', 'UpdateTask', { id: 't1', fields: { title: `od ${t.first.name}` } }, t.hlc);
    await rawOp(t.storage, t.second, 'data', 'UpdateTask', { id: 't1', fields: { title: `od ${t.second.name}` } }, t.hlc);
    const e = await fresh(t);
    expect(e.state.scopes.data.task.t1.title).toBe(`od ${t.second.name}`);
  });

  it('status race: the op of the lower key ID applies, the other is superseded', async () => {
    const t = await tie();
    const done = await rawOp(t.storage, t.second, 'data', 'CompleteTask', { id: 't1', from: 'assigned' }, t.hlc);
    const post = await rawOp(t.storage, t.first, 'data', 'PostponeTask', { id: 't1', from: 'assigned' }, t.hlc);
    const e = await fresh(t);
    expect(e.state.scopes.data.task.t1.status).toBe('postponed');
    const status = (opId: string) => e.audit.find((a) => a.opId === opId)!.status;
    expect([status(post.opId), status(done.opId)]).toEqual(['applied', 'superseded']);
  });

  it('2 tags with the same name: the tag of the lower key ID is the first tag', async () => {
    const t = await tie();
    await rawOp(t.storage, t.second, 'data', 'CreateTag', { id: 'g-second', name: 'Sklad' }, t.hlc);
    await rawOp(t.storage, t.first, 'data', 'CreateTag', { id: 'g-first', name: 'sklad' }, t.hlc);
    const e = await fresh(t);
    expect(e.state.scopes.data.tag['g-second']).toMatchObject({ status: 'merged', mergedInto: 'g-first' });
    expect(e.state.scopes.data.tag['g-first']).toMatchObject({ status: 'active' });
  });

  it('the replay result does not depend on the input order of tied ops', async () => {
    const t = await tie();
    await rawOp(t.storage, t.first, 'data', 'UpdateTask', { id: 't1', fields: { title: 'A' } }, t.hlc);
    await rawOp(t.storage, t.second, 'data', 'UpdateTask', { id: 't1', fields: { description: 'B', title: 'B' } }, t.hlc);
    await rawOp(t.storage, t.first, 'data', 'RemoveAssignee', { taskId: 't1', userId: t.petr.userId }, { ...t.hlc, c: t.hlc.c + 1 });
    await rawOp(t.storage, t.second, 'data', 'CompleteTask', { id: 't1', from: 'assigned' }, { ...t.hlc, c: t.hlc.c + 1 });
    const e = await fresh(t);
    const ops = e.audit.map((a) => ({ env: e.knownOps().find((x) => x.opId === a.opId && x.authorKeyId === a.authorKeyId)!, hash: a.hash }));
    const ref = canonicalize(e.state);
    for (const perm of [ops, [...ops].reverse(), [...ops.slice(5), ...ops.slice(0, 5)]])
      expect(canonicalize(replay(perm, { domain, trustRoot: e.trustRoot, validKeyBindings: e.validKeyBindings }).state)).toBe(ref);
    // The RemoveAssignee (lower key) sorts first: the task is "new" when the CompleteTask applies.
    expect(e.state.scopes.data.task.t1).toMatchObject({ title: 'B', status: 'done' });
  });
});
