// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Hand-made ops with bad data stay in the audit log (also from a key that nobody approved).
// The code that shows audit entries and entity values must not throw for them. Synthetic data only.
import type { AuditEntry } from 'oplog-core';
import { computeNotifications } from '../../src/domain/notifications';
import { buildTaskViews } from '../../src/domain/view';
import { changeLabel, entitiesOf, entityLabel, fieldText, tasksOf, valueText, visibleWrites } from '../../src/ui/audit';
import { fmtDate, fmtDateTime, fmtRelative, fmtTime, isoToInputs, opLabel, setLang, t } from '../../src/ui/i18n';
import { actor, rawOp, team, view } from '../helpers';

const userName = (id: string) => id;

/** All texts that the audit page and the task history make from 1 entry. */
function render(st: Parameters<typeof tasksOf>[0], a: AuditEntry): string[] {
  const out = [changeLabel(a), fmtDateTime(a.wallTime), ...a.notes.map((n) => opLabel(n.type)), ...tasksOf(st, a)];
  for (const x of entitiesOf(a)) out.push(entityLabel(st, a.scope, x.e, x.id, userName));
  for (const w of visibleWrites(a.writes)) out.push(fieldText(w.f, w.e), valueText(st, w.f, w.v, userName, w.e), valueText(st, w.f, w.before, userName, w.e));
  return out;
}

describe('hostile audit entries', () => {
  afterEach(() => setLang('cs'));

  it('an op of a key that nobody approved, with bad payloads, does not break the task history or the audit', async () => {
    const tm = await team();
    await tm.petr.w('CreateTask', { id: 't1', title: 'Objednat toner' });
    const mallory = await actor('mallory', tm.storage, tm.clock.now);
    const hlc = () => ({ t: tm.clock.now(), c: 0 });
    // A rejected AddKey makes the public key known: the replay then checks the signatures of mallory.
    await rawOp(tm.storage, mallory, 'roles', 'AddKey', { userId: mallory.userId, keyId: mallory.keyId, publicKey: mallory.publicKey }, hlc());
    await rawOp(tm.storage, mallory, 'data', 'Batch', { ops: [null] }, hlc());
    await rawOp(tm.storage, mallory, 'data', 'Batch', { ops: [{ type: 'AddComment', payload: null }, 'x', 7, { type: 'toString', payload: 'x' }] }, hlc());
    await rawOp(tm.storage, mallory, 'data', 'Batch', { ops: 'not a list' }, hlc());
    for (const type of ['toString', '__proto__', 'constructor', 'hasOwnProperty'])
      await rawOp(tm.storage, mallory, 'data', type, { id: 't1', taskId: 't1' }, hlc(), 'not a date');
    await tm.sync();
    const e = tm.eva.engine;
    const bad = e.audit.filter((a) => a.authorKeyId === mallory.keyId);
    expect(bad).toHaveLength(8);
    expect(bad.every((a) => a.status === 'rejected')).toBe(true);
    // The task history of TaskPanel.tsx (taskHistory): the filter over all audit entries.
    expect(() => e.audit.filter((a) => tasksOf(e.state, a).has('t1'))).not.toThrow();
    for (const lang of ['cs', 'en'] as const) {
      setLang(lang);
      for (const a of bad) for (const s of render(e.state, a)) expect(typeof s).toBe('string');
    }
    // The type filter of the audit page sorts all types by their label.
    const types = [...new Set(e.audit.flatMap((a) => [a.type, ...(a.itemTypes ?? [])]))];
    expect(() => types.sort((x, y) => opLabel(x).localeCompare(opLabel(y), 'cs'))).not.toThrow();
    // The ops of the unknown key with the task ID touch the task (they show in its history as rejected).
    expect(e.audit.filter((a) => tasksOf(e.state, a).has('t1')).length).toBeGreaterThan(1);
    expect(() => computeNotifications({ state: e.state, audit: e.audit, views: buildTaskViews(e.state), me: tm.eva.userId, now: tm.clock.get() })).not.toThrow();
  });

  it('opLabel uses only its own table entries', () => {
    for (const type of ['toString', '__proto__', 'constructor', 'valueOf', 'hasOwnProperty']) expect(opLabel(type)).toBe(type);
    expect(opLabel(null)).toBe('null');
    expect(opLabel('CreateTask')).toBe('Vytvoření úkolu');
    expect(changeLabel({ type: 'Batch', itemTypes: ['toString', 'toString', '__proto__'] } as unknown as AuditEntry)).toBe('2× toString, __proto__');
    expect(changeLabel({ type: 'Batch', itemTypes: 'x' } as unknown as AuditEntry)).toBe('Více změn najednou');
  });

  it('tasksOf accepts any payload', () => {
    const st = { scopes: {} } as never;
    const entry = (payload: unknown, type = 'Batch') => ({ scope: 'data', type, writes: [], payload }) as unknown as AuditEntry;
    for (const p of [{ ops: [null] }, { ops: [undefined, 1, 'x', [], { payload: null }, { payload: 5 }] }, { ops: null }, null, 'x', 5, []]) {
      expect(() => tasksOf(st, entry(p))).not.toThrow();
      expect(() => tasksOf(st, entry(p, 'CreateTask'))).not.toThrow();
    }
    expect([...tasksOf(st, entry({ ops: [null, { type: 'AddComment', payload: { taskId: 't9' } }] }))]).toEqual(['t9']);
  });

  it('a date that is not valid gives a placeholder and no error', () => {
    for (const lang of ['cs', 'en'] as const) {
      setLang(lang);
      const bad = t('common.badDate');
      for (const v of ['not a date', '', '2026-13-45T99:99:99Z', 'toString', undefined as unknown as string, null as unknown as string, 5 as unknown as string]) {
        expect(fmtDate(v)).toBe(bad);
        expect(fmtTime(v)).toBe(bad);
        expect(fmtDateTime(v)).toBe(bad);
        expect(fmtDateTime(v, true)).toBe(bad);
        expect(fmtRelative(v, Date.now())).toBe('');
        expect(isoToInputs(v)).toEqual({ date: '', time: '' });
      }
    }
    setLang('cs');
    expect(fmtDateTime('2026-11-19T13:30:00.000Z')).toBe('19. 11. 2026 14:30');
  });

  it('a task with a createdAt that is not a date (wallTime of an approved user) shows a placeholder', async () => {
    const tm = await team();
    await rawOp(tm.storage, tm.petr, 'data', 'CreateTask', { id: 'bad', title: 'x' }, { t: tm.clock.now(), c: 0 }, 'not a date');
    await tm.sync();
    const a = tm.eva.engine.audit.find((x) => x.payload.id === 'bad')!;
    expect(a.status).toBe('applied');
    const v = view(tm.eva, 'bad');
    expect(v.createdAt).toBe('not a date');
    expect(fmtDate(v.createdAt)).toBe('(neplatné datum)');
    const st = tm.eva.engine.state;
    for (const s of render(st, a)) expect(typeof s).toBe('string');
    expect(valueText(st, 'createdAt', 'not a date', userName, 'task')).toBe('(neplatné datum)');
    expect(valueText(st, 'due', { at: 'not a date', allDay: true }, userName, 'task')).toBe('(neplatné datum)');
    expect(valueText(st, 'due', { at: null }, userName, 'task')).toBe('(neplatné datum)');
  });
});
