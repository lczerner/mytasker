// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// The field list and the warnings of the Revert dialog (revertChanges, revertDangers). Synthetic data only.
import { planRevert, type AuditEntry, type OpMeta, type RevertPlan } from 'oplog-core';
import { revertChanges, revertDangers } from '../../src/ui/audit';
import { team, type Actor } from '../helpers';

function plan(admin: Actor, a: AuditEntry): RevertPlan {
  const now = Date.parse('2026-11-25T08:00:00Z');
  const meta: OpMeta = { opId: 'plan', scope: a.scope, authorKeyId: admin.keyId, userId: admin.userId, seq: 1, hlc: { t: now, c: 0 }, wallTime: new Date(now).toISOString(), envType: 'Revert', item: 0 };
  const p = planRevert(admin.engine.result, a, admin.engine.domain, meta, admin.engine.validKeyBindings);
  if ('error' in p) throw new Error(p.error);
  return p;
}

describe('revert changes', () => {
  it('a Revert of an old AddAssignee on a verified task: the status changes and the completion data is cleared', async () => {
    const tm = await team();
    await tm.petr.w('CreateTask', { id: 't1', title: 'Objednat toner' });
    const add = await tm.petr.w('AddAssignee', { taskId: 't1', userId: tm.eva.userId });
    await tm.sync();
    await tm.eva.w('CompleteTask', { id: 't1', from: 'assigned' });
    await tm.sync();
    await tm.vera.w('VerifyTask', { id: 't1', from: 'done' });
    await tm.sync();
    const st = tm.admin.engine.state;
    expect(st.scopes.data!.task!.t1!.status).toBe('verified');
    const entry = tm.admin.engine.audit.find((x) => x.opId === add.opId && x.authorKeyId === add.authorKeyId)!;
    // The dialog uses the writes of the probe: they also have the fields that normalize computes.
    const probe = tm.admin.engine.check(tm.admin.keyId, 'data', 'Revert', plan(tm.admin, entry).payload as never);
    expect(probe.status).toBe('applied');
    const changes = revertChanges(st, 'data', probe.writes);
    const task = Object.fromEntries(changes.filter((c) => c.e === 'task' && c.id === 't1').map((c) => [c.f, [c.now, c.after]]));
    expect(task.status).toEqual(['verified', 'new']);
    for (const f of ['completedAt', 'completedBy', 'verifiedAt', 'verifiedBy']) expect(task[f]?.[1]).toBeNull();
    expect(task.completedBy[0]).toBe(tm.eva.userId);
    expect(task.verifiedBy[0]).toBe(tm.vera.userId);
    expect(changes.some((c) => c.e === 'assignee' && c.f === 'on' && c.now === true && c.after === false)).toBe(true);
    // Each entry is a real change of the current state.
    for (const c of changes) expect(JSON.stringify(c.now)).not.toBe(JSON.stringify(c.after));
    expect(revertDangers(changes)).toEqual([{ taskId: 't1', status: { from: 'verified', to: 'new' }, cleared: ['completedAt', 'completedBy', 'verifiedAt', 'verifiedBy'] }]);
  });

  it('a Revert of a title edit has no danger', async () => {
    const tm = await team();
    await tm.petr.w('CreateTask', { id: 't1', title: 'A' });
    const edit = await tm.petr.w('UpdateTask', { id: 't1', fields: { title: 'B' } });
    await tm.sync();
    const entry = tm.admin.engine.audit.find((x) => x.opId === edit.opId && x.authorKeyId === edit.authorKeyId)!;
    const changes = revertChanges(tm.admin.engine.state, 'data', plan(tm.admin, entry).writes);
    expect(changes.map((c) => [c.e, c.f, c.now, c.after])).toEqual([['task', 'title', 'B', 'A']]);
    expect(revertDangers(changes)).toEqual([]);
  });

  it('the last write of a field gives the value after the revert; equal values are left out', () => {
    const st = { scopes: { data: { task: { t1: { status: 'done', title: 'x', completedAt: '2026-11-19T08:00:00.000Z' } } } } } as never;
    const changes = revertChanges(st, 'data', [
      { e: 'task', id: 't1', f: 'status', v: 'assigned' },
      { e: 'task', id: 't1', f: 'status', v: 'done' },
      { e: 'task', id: 't1', f: 'title', v: 'x' },
      { e: 'task', id: 't1', f: 'completedAt', v: null },
      { e: 'task', id: 't1', f: 'toString', v: null },
    ]);
    expect(changes).toEqual([{ e: 'task', id: 't1', f: 'completedAt', now: '2026-11-19T08:00:00.000Z', after: null }]);
    expect(revertDangers(changes)).toEqual([{ taskId: 't1', cleared: ['completedAt'] }]);
  });
});
