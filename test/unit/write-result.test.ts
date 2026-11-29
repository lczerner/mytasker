import type { AuditEntry } from 'oplog-core';
import { describe, expect, it } from 'vitest';
import { writeResult } from '../../src/ui/write-result';
import { team } from '../helpers';

describe('writeResult: the result of act() after engine.write() (audit M3)', () => {
  it('an applied op shows "saved", a superseded op the superseded text', async () => {
    const { petr } = await team();
    const a = await petr.w('CreateTask', { id: 't1', title: 'x' });
    expect(writeResult(petr.engine.audit, a.opId, a.authorKeyId)).toMatchObject({ status: 'applied', toast: { key: 'task.saved', kind: 'ok' } });
    await petr.w('DeleteTask', { id: 't1', from: 'new' });
    const b = await petr.w('UpdateTask', { id: 't1', fields: { title: 'y' } });
    expect(writeResult(petr.engine.audit, b.opId, b.authorKeyId)).toMatchObject({ status: 'superseded', toast: { key: 'msg.superseded', kind: 'info' } });
  });

  it('no audit entry: rejected with an error, not "saved"', async () => {
    const { petr } = await team();
    const a = await petr.w('CreateTask', { id: 't1', title: 'x' });
    expect(writeResult(petr.engine.audit, 'other-op', a.authorKeyId)).toMatchObject({ status: 'rejected', toast: { key: 'msg.notApplied', kind: 'error' } });
    // The same opId of another key is not the own op.
    expect(writeResult(petr.engine.audit, a.opId, 'other-key')).toMatchObject({ status: 'rejected', toast: { key: 'msg.notApplied' } });
  });

  it('a rejected entry: rejected with an error; no-effect: no toast', () => {
    const e = (status: AuditEntry['status']) => [{ opId: 'o', authorKeyId: 'k', status, reason: 'unauthorized' }] as unknown as AuditEntry[];
    expect(writeResult(e('rejected'), 'o', 'k')).toMatchObject({ status: 'rejected', toast: { key: 'msg.notApplied', kind: 'error' } });
    expect(writeResult(e('no-effect'), 'o', 'k')).toMatchObject({ status: 'no-effect', toast: null });
  });
});
