import type { AuditEntry, AuditStatus } from 'oplog-core';

/** The toast after a write: a text key of i18n.ts and its kind, or null for no toast. */
export type WriteToast = { key: 'msg.notApplied' | 'msg.superseded' | 'task.saved'; kind: 'error' | 'info' | 'ok' } | null;

/**
 * The result of a write that `engine.write()` returned with no error. The replay can still reject
 * the op, for example because of a revocation that came from another PC. Then the UI must not show
 * "saved". An opId is unique only for 1 author key: the search compares the key too.
 */
export function writeResult(audit: readonly AuditEntry[], opId: string, authorKeyId: string): { status: AuditStatus; toast: WriteToast; entry?: AuditEntry } {
  const entry = audit.find((x) => x.opId === opId && x.authorKeyId === authorKeyId);
  if (!entry || entry.status === 'rejected') return { status: 'rejected', toast: { key: 'msg.notApplied', kind: 'error' }, entry };
  if (entry.status === 'superseded') return { status: 'superseded', toast: { key: 'msg.superseded', kind: 'info' }, entry };
  if (entry.status === 'applied') return { status: 'applied', toast: { key: 'task.saved', kind: 'ok' }, entry };
  return { status: entry.status, toast: null, entry };
}
