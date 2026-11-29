// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Rules of the data scope in docs/data-model.md that had no test (audit finding M17).
// The expected values are written here again from the docs, independent of src/domain.
import { makeCtx, NO_KEY_BINDINGS, planRevert, type State } from 'oplog-core';
import { buildTaskViews, comparePos, computeNotifications, domain, downloadName, isBlockedFileName, normalize, normalizeTagName, unread, type Notification } from '../../src/domain';
import { lastAudit, task, team, view, type Actor } from '../helpers';

const SHA = 'd'.repeat(64);
const att = (id: string, extra: Record<string, unknown> = {}) => ({ id, taskId: 't1', sha256: SHA, name: 'smlouva.pdf', mime: 'application/pdf', size: 1000, ...extra });
const data = (a: Actor) => a.engine.state.scopes.data;

describe('status ops: other writes (data-model §9 table)', () => {
  it('DeleteTask writes statusBeforeDelete, deletedAt and deletedBy; RestoreTask clears them', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    const del = await admin.w('DeleteTask', { id: 't1', from: 'new' });
    expect(task(admin, 't1')).toMatchObject({ status: 'deleted', statusBeforeDelete: 'new', deletedAt: del.wallTime, deletedBy: admin.userId });
    await admin.w('RestoreTask', { id: 't1', from: 'deleted' });
    expect(task(admin, 't1')).toMatchObject({ status: 'new', statusBeforeDelete: null, deletedAt: null, deletedBy: null });
  });

  it('CreateTask: status new, createdAt and createdBy from the op', async () => {
    const { petr } = await team();
    const c = await petr.w('CreateTask', { id: 't1', title: 'x' });
    expect(task(petr, 't1')).toMatchObject({ status: 'new', createdAt: c.wallTime, createdBy: petr.userId, due: null, description: '' });
  });

  it('VerifyTask writes verifiedAt and verifiedBy; CompleteTask without completedAt uses the wallTime', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    const c = await admin.w('CompleteTask', { id: 't1', from: 'new' });
    expect(task(admin, 't1')).toMatchObject({ completedAt: c.wallTime, completedBy: admin.userId, completeRef: c.opId });
    const v = await admin.w('VerifyTask', { id: 't1', from: 'done' });
    expect(task(admin, 't1')).toMatchObject({ verifiedAt: v.wallTime, verifiedBy: admin.userId });
  });
});

describe('derived status rules (data-model §9)', () => {
  const FIELDS = { completedAt: 'X', completedBy: 'u', completeRef: 'r', verifiedAt: 'Y', verifiedBy: 'v' };
  /** The writes of the derived rules for a task with all completion and verification fields set. */
  const derived = (status: string) => {
    const state: State = { scopes: { roles: {}, data: { task: { t: { id: 't', status, assigneeCount: 0, ...FIELDS } } } } };
    const ctx = makeCtx(state, { opId: 'x', scope: 'data', authorKeyId: 'k', userId: 'u', seq: 1, hlc: { t: 1, c: 0 }, wallTime: '', envType: 'x', item: 0 }, NO_KEY_BINDINGS);
    const out = normalize([{ e: 'task', id: 't', f: 'title', v: 'y', before: 'x', existed: true }], ctx);
    return Object.fromEntries(out.filter((w) => w.f !== 'assigneeCount').map((w) => [w.f, w.v]));
  };
  const NULLS = { completedAt: null, completedBy: null, completeRef: null, verifiedAt: null, verifiedBy: null };

  it('rule 2: status new, assigned or postponed clears the completion and verification fields', () => {
    expect(derived('new')).toEqual(NULLS);
    expect(derived('assigned')).toEqual({ ...NULLS, status: 'new' });
    expect(derived('postponed')).toEqual(NULLS);
  });

  it('rule 3: status done clears only the verification fields', () => {
    expect(derived('done')).toEqual({ verifiedAt: null, verifiedBy: null });
  });

  it('other statuses keep the fields', () => {
    expect(derived('verified')).toEqual({});
    expect(derived('deleted')).toEqual({});
  });

  it('in the replay: a Revert that writes completedAt on a postponed task does not leave it', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('CompleteTask', { id: 't1', from: 'new' });
    const up = await admin.w('UpdateTask', { id: 't1', fields: { completedAt: '2026-11-10T10:00:00.000Z' } });
    await admin.w('ReturnTask', { id: 't1', from: 'done', commentId: 'r1', text: 'Oprav' });
    await admin.w('PostponeTask', { id: 't1', from: 'new' });
    const target = admin.engine.audit.find((a) => a.opId === up.opId)!;
    const p = planRevert(admin.engine.result, target, domain, { opId: 'p', scope: 'data', authorKeyId: admin.keyId, userId: admin.userId, seq: 1, hlc: { t: 0, c: 0 }, wallTime: '', envType: 'Revert', item: 0 }, admin.engine.validKeyBindings);
    if ('error' in p) throw new Error(p.error);
    await admin.w('Revert', p.payload);
    expect(lastAudit(admin).status).toBe('applied');
    expect(task(admin, 't1')).toMatchObject({ status: 'postponed', completedAt: null, completedBy: null, completeRef: null });
  });
});

describe('superseded rules (data-model §5.6, §6.1)', () => {
  it('ops on a deleted task are superseded, except RestoreTask', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('AddSubtask', { id: 's1', taskId: 't1', text: 'a', pos: 'V' });
    await admin.w('AddComment', { id: 'c1', taskId: 't1', text: 'a', mentions: [] });
    await admin.w('DeleteTask', { id: 't1', from: 'new' });
    for (const [type, p] of [
      ['UpdateTask', { id: 't1', fields: { title: 'y' } }],
      ['AddAssignee', { taskId: 't1', userId: admin.userId }],
      ['AddSubtask', { id: 's2', taskId: 't1', text: 'b', pos: 'W' }],
      ['EditSubtask', { id: 's1', text: 'b' }],
      ['AddComment', { id: 'c2', taskId: 't1', text: 'b', mentions: [] }],
      ['EditComment', { id: 'c1', text: 'b', mentions: [] }],
      ['DeleteComment', { id: 'c1' }],
      ['AddLink', { id: 'l1', taskId: 't1', url: 'https://example.invalid', title: '' }],
      ['AddAttachment', att('a1')],
    ] as const) {
      await admin.w(type, p);
      expect(lastAudit(admin).status, type).toBe('superseded');
    }
    await admin.w('RestoreTask', { id: 't1', from: 'deleted' });
    expect(lastAudit(admin).status).toBe('applied');
  });

  it('a verified task: comment ops apply; edits of fields, subtasks, links, tags and attachments are superseded', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('AddSubtask', { id: 's1', taskId: 't1', text: 'a', pos: 'V' });
    await admin.w('AddLink', { id: 'l1', taskId: 't1', url: 'https://example.invalid/a', title: '' });
    await admin.w('AddComment', { id: 'c1', taskId: 't1', text: 'a', mentions: [] });
    await admin.w('CreateTag', { id: 'g1', name: 'sklad' });
    await admin.w('CompleteTask', { id: 't1', from: 'new' });
    await admin.w('VerifyTask', { id: 't1', from: 'done' });
    for (const [type, p] of [
      ['UpdateTask', { id: 't1', fields: { title: 'y' } }],
      ['EditSubtask', { id: 's1', text: 'b' }],
      ['CheckSubtask', { id: 's1', done: true }],
      ['MoveSubtask', { id: 's1', pos: 'F' }],
      ['RemoveSubtask', { id: 's1' }],
      ['EditLink', { id: 'l1', url: 'https://example.invalid/b', title: '' }],
      ['RemoveLink', { id: 'l1' }],
      ['AddLink', { id: 'l2', taskId: 't1', url: 'https://example.invalid/c', title: '' }],
      ['AddTaskTag', { taskId: 't1', tagId: 'g1' }],
      ['AddAttachment', att('a1')],
      ['PostponeTask', { id: 't1', from: 'new' }],
    ] as const) {
      await admin.w(type, p);
      expect(lastAudit(admin).status, type).toBe('superseded');
    }
    for (const [type, p] of [
      ['AddComment', { id: 'c2', taskId: 't1', text: 'b', mentions: [] }],
      ['EditComment', { id: 'c1', text: 'b', mentions: [] }],
      ['DeleteComment', { id: 'c2' }],
    ] as const) {
      await admin.w(type, p);
      expect(lastAudit(admin).status, type).toBe('applied');
    }
    expect(data(admin).comment.c2.status).toBe('deleted');
  });

  it('an op on a removed child is superseded', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('AddSubtask', { id: 's1', taskId: 't1', text: 'a', pos: 'V' });
    await admin.w('AddLink', { id: 'l1', taskId: 't1', url: 'https://example.invalid/a', title: '' });
    await admin.w('AddComment', { id: 'c1', taskId: 't1', text: 'a', mentions: [] });
    await admin.w('AddAttachment', att('a1'));
    for (const [type, p] of [['RemoveSubtask', { id: 's1' }], ['RemoveLink', { id: 'l1' }], ['DeleteComment', { id: 'c1' }], ['RemoveAttachment', { id: 'a1' }]] as const) await admin.w(type, p);
    expect([data(admin).subtask.s1.status, data(admin).link.l1.status, data(admin).comment.c1.status, data(admin).attachment.a1.status]).toEqual(['removed', 'removed', 'deleted', 'removed']);
    for (const [type, p] of [
      ['EditSubtask', { id: 's1', text: 'b' }],
      ['CheckSubtask', { id: 's1', done: true }],
      ['EditLink', { id: 'l1', url: 'https://example.invalid/b', title: '' }],
      ['EditComment', { id: 'c1', text: 'b', mentions: [] }],
      ['RemoveAttachment', { id: 'a1' }],
    ] as const) {
      await admin.w(type, p);
      expect(lastAudit(admin).status, type).toBe('superseded');
    }
  });

  it('an op on a child of a task that does not exist is superseded', async () => {
    const { admin } = await team();
    for (const [type, p] of [
      ['AddSubtask', { id: 's1', taskId: 'nope', text: 'a', pos: 'V' }],
      ['AddLink', { id: 'l1', taskId: 'nope', url: 'https://example.invalid', title: '' }],
      ['AddComment', { id: 'c1', taskId: 'nope', text: 'a', mentions: [] }],
      ['AddAttachment', { ...att('a1'), taskId: 'nope' }],
      ['AddAssignee', { taskId: 'nope', userId: admin.userId }],
    ] as const) {
      await admin.w(type, p);
      expect(lastAudit(admin).status, type).toBe('superseded');
    }
  });

  it('completedAt: superseded on a task that is not done, also for the admin', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('UpdateTask', { id: 't1', fields: { completedAt: '2026-11-10T10:00:00.000Z' } });
    expect(lastAudit(admin).status).toBe('superseded');
    expect(task(admin, 't1')!.completedAt ?? null).toBe(null);
  });

  it('completedAt: a user who is not the completer cannot change it; the completer can', async () => {
    const { petr, eva, sync } = await team();
    await eva.w('CreateTask', { id: 't1', title: 'x' });
    await eva.w('CompleteTask', { id: 't1', from: 'new' });
    await sync();
    await petr.w('UpdateTask', { id: 't1', fields: { completedAt: '2026-11-10T10:00:00.000Z' } });
    expect(lastAudit(petr).status).toBe('superseded');
    await sync();
    await eva.w('UpdateTask', { id: 't1', fields: { completedAt: '2026-11-10T10:00:00.000Z' } });
    expect(task(eva, 't1')!.completedAt).toBe('2026-11-10T10:00:00.000Z');
  });

  it('CheckSubtask writes doneBy and doneAt, and clears them for done = false', async () => {
    const { petr } = await team();
    await petr.w('CreateTask', { id: 't1', title: 'x' });
    await petr.w('AddSubtask', { id: 's1', taskId: 't1', text: 'a', pos: 'V' });
    const ck = await petr.w('CheckSubtask', { id: 's1', done: true });
    expect(data(petr).subtask.s1).toMatchObject({ done: true, doneBy: petr.userId, doneAt: ck.wallTime });
    await petr.w('CheckSubtask', { id: 's1', done: false });
    expect(data(petr).subtask.s1).toMatchObject({ done: false, doneBy: null, doneAt: null });
  });

  it('EditComment writes editedAt', async () => {
    const { petr } = await team();
    await petr.w('CreateTask', { id: 't1', title: 'x' });
    await petr.w('AddComment', { id: 'c1', taskId: 't1', text: 'a', mentions: [] });
    expect(data(petr).comment.c1.editedAt).toBe(null);
    const ed = await petr.w('EditComment', { id: 'c1', text: 'b', mentions: [] });
    expect(data(petr).comment.c1).toMatchObject({ text: 'b', editedAt: ed.wallTime });
  });
});

describe('create ops with an ID that exists already are superseded (data-model §3)', () => {
  it('for each create op type, and the entity does not change', async () => {
    const { petr, eva, sync } = await team();
    await petr.w('CreateTask', { id: 't1', title: 'Petrův' });
    await petr.w('AddSubtask', { id: 's1', taskId: 't1', text: 'Petr', pos: 'V' });
    await petr.w('AddLink', { id: 'l1', taskId: 't1', url: 'https://example.invalid/p', title: 'Petr' });
    await petr.w('AddComment', { id: 'c1', taskId: 't1', text: 'Petr', mentions: [] });
    await petr.w('AddAttachment', att('a1', { name: 'petr.pdf' }));
    await petr.w('CreateTag', { id: 'g1', name: 'Petr' });
    await sync();
    const before = JSON.stringify(data(eva));
    for (const [type, p] of [
      ['CreateTask', { id: 't1', title: 'Evin' }],
      ['AddSubtask', { id: 's1', taskId: 't1', text: 'Eva', pos: 'W' }],
      ['AddLink', { id: 'l1', taskId: 't1', url: 'https://example.invalid/e', title: 'Eva' }],
      ['AddComment', { id: 'c1', taskId: 't1', text: 'Eva', mentions: [] }],
      ['AddAttachment', att('a1', { name: 'eva.pdf' })],
      ['CreateTag', { id: 'g1', name: 'Eva' }],
    ] as const) {
      await eva.w(type, p);
      expect(lastAudit(eva).status, type).toBe('superseded');
    }
    expect(JSON.stringify(data(eva))).toBe(before);
  });
});

describe('attachments (data-model §5.4, §11)', () => {
  it('sha256 must be 64 lowercase hex characters (AddAttachment and PurgeBlob)', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    for (const sha256 of ['../x', 'A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64)]) {
      await expect(admin.w('AddAttachment', att('a1', { sha256 }))).rejects.toThrow('sha256');
      await expect(admin.w('PurgeBlob', { sha256, reason: 'x' })).rejects.toThrow('sha256');
    }
  });

  it('a negative size is an invalid payload', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await expect(admin.w('AddAttachment', att('a1', { size: -1 }))).rejects.toThrow('size');
  });

  it('the size limit applies in the replay (default 25 MB)', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('AddAttachment', att('a1', { size: 25 * 1024 * 1024 }));
    expect(lastAudit(admin).status).toBe('applied');
    await admin.w('AddAttachment', att('a2', { size: 25 * 1024 * 1024 + 1 }));
    expect(lastAudit(admin)).toMatchObject({ status: 'superseded', reason: 'the file is larger than the limit' });
  });

  it('a purged blob makes a later AddAttachment superseded; PurgeBlob writes purgedBy, purgedAt and the reason', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    const pg = await admin.w('PurgeBlob', { sha256: SHA, reason: 'omyl' });
    expect(data(admin).blob[SHA]).toEqual({ id: SHA, purged: true, purgedBy: admin.userId, purgedAt: pg.wallTime, reason: 'omyl' });
    await admin.w('AddAttachment', att('a1'));
    expect(lastAudit(admin)).toMatchObject({ status: 'superseded', reason: 'an admin removed this file' });
  });

  it('RemoveAttachment: status removed; the attachment does not show', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('AddAttachment', att('a1'));
    await admin.w('RemoveAttachment', { id: 'a1' });
    expect(data(admin).attachment.a1.status).toBe('removed');
    expect(view(admin, 't1').attachments).toEqual([]);
  });

  /** data-model §11 (Q-22): the blocked extensions. */
  const BLOCKED = ['html', 'htm', 'xht', 'xhtm', 'xhtml', 'shtm', 'shtml', 'svg', 'svgz', 'xml', 'xsl', 'mht', 'mhtml'];
  /** data-model §11 step 4: the safe extensions. */
  const SAFE = ['pdf', 'txt', 'csv', 'md', 'rtf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'zip', '7z', 'eml', 'msg'];

  it('blocks each blocked extension, with case ignored, after the clean steps 1 to 3', () => {
    for (const ext of BLOCKED) {
      for (const name of [`a.${ext}`, `A.${ext.toUpperCase()}`, `.${ext}`, `a.${ext}.`, `a.${ext} . `, `a<.${ext}`]) expect(isBlockedFileName(name), name).toBe(true);
      expect(isBlockedFileName(`a.${ext}x`)).toBe(false);
    }
    for (const ext of SAFE) expect(isBlockedFileName(`a.${ext}`)).toBe(false);
    expect(isBlockedFileName('html')).toBe(false);
  });

  it('download name: safe extensions stay, all others get ".txt"', () => {
    for (const ext of SAFE) expect(downloadName(`a.${ext}`)).toBe(`a.${ext}`);
    for (const ext of [...BLOCKED, 'exe', 'js', 'bat', 'lnk', 'hta']) expect(downloadName(`a.${ext}`)).toBe(`a.${ext}.txt`);
    expect(downloadName('a.pdf. . ')).toBe('a.pdf');
    expect(downloadName('a:b*c?.pdf')).toBe('abc.pdf');
    expect(downloadName('x'.repeat(130))).toBe(`${'x'.repeat(120)}.txt`);
    const long = downloadName(`${'y'.repeat(200)}.pdf`);
    expect(long).toBe(`${'y'.repeat(116)}.pdf`);
  });
});

describe('text rules and limits (data-model §5.6)', () => {
  /** data-model §5.6: the text limits in characters. */
  const LIMIT = { title: 200, description: 20_000, comment: 10_000, subtask: 500, tagName: 40, url: 2_000 };

  it('each text accepts its limit and refuses 1 character more', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't0', title: 'x' });
    const url = (n: number) => `https://example.invalid/${'u'.repeat(n - 'https://example.invalid/'.length)}`;
    const cases: [string, (n: number, id: string) => Record<string, unknown>, number][] = [
      ['CreateTask', (n, id) => ({ id, title: 'T'.repeat(n) }), LIMIT.title],
      ['CreateTask', (n, id) => ({ id, title: 'x', description: 'D'.repeat(n) }), LIMIT.description],
      ['AddComment', (n, id) => ({ id, taskId: 't0', text: 'C'.repeat(n), mentions: [] }), LIMIT.comment],
      ['AddSubtask', (n, id) => ({ id, taskId: 't0', text: 'S'.repeat(n), pos: 'V' }), LIMIT.subtask],
      ['CreateTag', (n, id) => ({ id, name: `${id}${'G'.repeat(n - id.length)}` }), LIMIT.tagName],
      ['AddLink', (n, id) => ({ id, taskId: 't0', url: url(n), title: '' }), LIMIT.url],
    ];
    let k = 0;
    for (const [type, p, n] of cases) {
      await admin.w(type, p(n, `ok${k}`));
      expect(lastAudit(admin).status, `${type} ${n}`).toBe('applied');
      await expect(admin.w(type, p(n + 1, `no${k}`)), `${type} ${n + 1}`).rejects.toThrow();
      k++;
    }
  });

  it('line breaks: permitted in description and comment, refused in title, subtask and tag name', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x', description: 'a\nb' });
    await admin.w('AddComment', { id: 'c1', taskId: 't1', text: 'a\nb', mentions: [] });
    await expect(admin.w('CreateTask', { id: 't2', title: 'a\nb' })).rejects.toThrow();
    await expect(admin.w('AddSubtask', { id: 's1', taskId: 't1', text: 'a\nb', pos: 'V' })).rejects.toThrow();
    await expect(admin.w('CreateTag', { id: 'g1', name: 'a\nb' })).rejects.toThrow();
  });

  it('an empty title is refused', async () => {
    const { admin } = await team();
    await expect(admin.w('CreateTask', { id: 't1', title: '' })).rejects.toThrow();
  });

  it('links: only http:, https: and mailto:', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    let n = 0;
    for (const url of ['http://example.invalid', 'https://example.invalid', 'mailto:a@example.invalid']) await admin.w('AddLink', { id: `l${n++}`, taskId: 't1', url, title: '' });
    for (const url of ['ftp://example.invalid', 'file:///c:/x', 'javascript:x', 'data:text/plain,x']) await expect(admin.w('AddLink', { id: `l${n++}`, taskId: 't1', url, title: '' })).rejects.toThrow();
  });

  it('"/" is refused in id, taskId, tagId, userId and into', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('CreateTag', { id: 'g1', name: 'a' });
    for (const [type, p] of [
      ['CreateTask', { id: 'a/b', title: 'x' }],
      ['AddSubtask', { id: 's1', taskId: 't1/x', text: 'a', pos: 'V' }],
      ['AddTaskTag', { taskId: 't1', tagId: 'g1/x' }],
      ['AddAssignee', { taskId: 't1', userId: 'u/x' }],
      ['MergeTag', { id: 'g1', into: 'g2/x' }],
    ] as const)
      await expect(admin.w(type, p), type).rejects.toThrow('"/" is not permitted');
  });
});

describe('tags (data-model §10.3)', () => {
  it('normalized name: NFD without combining marks, lowercase, trim, 1 space for white space', () => {
    expect(normalizeTagName('  Účetní\t \n  DOKLADY ')).toBe('ucetni doklady');
    expect(normalizeTagName('Ä')).toBe('a');
  });

  it('AddTaskTag of a deleted tag, and of a tag that resolves to a deleted tag, is superseded', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('CreateTag', { id: 'a', name: 'a' });
    await admin.w('CreateTag', { id: 'b', name: 'b' });
    await admin.w('MergeTag', { id: 'a', into: 'b' });
    await admin.w('DeleteTag', { id: 'b' });
    for (const tagId of ['a', 'b']) {
      await admin.w('AddTaskTag', { taskId: 't1', tagId });
      expect(lastAudit(admin).status).toBe('superseded');
    }
  });

  it('RenameTag, MergeTag and DeleteTag of a tag that is not active are superseded; MergeTag into itself too', async () => {
    const { admin } = await team();
    await admin.w('CreateTag', { id: 'a', name: 'a' });
    await admin.w('CreateTag', { id: 'b', name: 'b' });
    await admin.w('CreateTag', { id: 'c', name: 'c' });
    await admin.w('MergeTag', { id: 'c', into: 'c' });
    expect(lastAudit(admin).status).toBe('superseded');
    await admin.w('MergeTag', { id: 'a', into: 'b' });
    for (const [type, p] of [
      ['RenameTag', { id: 'a', name: 'nové' }],
      ['MergeTag', { id: 'a', into: 'c' }],
      ['MergeTag', { id: 'c', into: 'a' }],
      ['DeleteTag', { id: 'a' }],
    ] as const) {
      await admin.w(type, p);
      expect(lastAudit(admin).status, `${type} ${JSON.stringify(p)}`).toBe('superseded');
    }
    expect(admin.engine.state.scopes.data.tag.a).toMatchObject({ name: 'a', status: 'merged', mergedInto: 'b' });
  });

  it('after a Revert, 2 active tags can have the same name: a new tag merges into the one whose CreateTag sorts first', async () => {
    const { admin } = await team();
    await admin.w('CreateTag', { id: 'first', name: 'sklad' });
    await admin.w('CreateTag', { id: 'second', name: 'jiný' });
    const ren = await admin.w('RenameTag', { id: 'first', name: 'nový' });
    await admin.w('RenameTag', { id: 'second', name: 'Sklad' });
    const target = admin.engine.audit.find((a) => a.opId === ren.opId)!;
    const p = planRevert(admin.engine.result, target, domain, { opId: 'p', scope: 'data', authorKeyId: admin.keyId, userId: admin.userId, seq: 1, hlc: { t: 0, c: 0 }, wallTime: '', envType: 'Revert', item: 0 }, admin.engine.validKeyBindings);
    if ('error' in p) throw new Error(p.error);
    await admin.w('Revert', p.payload);
    const tag = admin.engine.state.scopes.data.tag;
    expect([tag.first.status, tag.first.norm, tag.second.status, tag.second.norm]).toEqual(['active', 'sklad', 'active', 'sklad']);
    await admin.w('CreateTag', { id: 'third', name: 'SKLAD' });
    expect(admin.engine.state.scopes.data.tag.third).toMatchObject({ status: 'merged', mergedInto: 'first' });
  });

  it('a task with only a merged tag shows the tag that it resolves to', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('CreateTag', { id: 'a', name: 'a' });
    await admin.w('CreateTag', { id: 'b', name: 'b' });
    await admin.w('AddTaskTag', { taskId: 't1', tagId: 'a' });
    await admin.w('MergeTag', { id: 'a', into: 'b' });
    expect(view(admin, 't1').tags).toEqual([{ id: 'b', name: 'b' }]);
  });

  it('RemoveTaskTag removes each tag link of the task that resolves to the same tag', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('CreateTag', { id: 'a', name: 'a' });
    await admin.w('CreateTag', { id: 'b', name: 'b' });
    await admin.w('AddTaskTag', { taskId: 't1', tagId: 'a' });
    await admin.w('AddTaskTag', { taskId: 't1', tagId: 'b' });
    await admin.w('MergeTag', { id: 'a', into: 'b' });
    await admin.w('RemoveTaskTag', { taskId: 't1', tagId: 'a' });
    expect([admin.engine.state.scopes.data.taskTag['t1/a'].on, admin.engine.state.scopes.data.taskTag['t1/b'].on]).toEqual([false, false]);
  });

  it('a task shows each resolved tag 1 time', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('CreateTag', { id: 'a', name: 'a' });
    await admin.w('CreateTag', { id: 'b', name: 'b' });
    await admin.w('AddTaskTag', { taskId: 't1', tagId: 'a' });
    await admin.w('AddTaskTag', { taskId: 't1', tagId: 'b' });
    await admin.w('MergeTag', { id: 'a', into: 'b' });
    expect(view(admin, 't1').tags).toEqual([{ id: 'b', name: 'b' }]);
  });
});

describe('subtask order (data-model §10.2)', () => {
  it('sorts by (pos, id) with code units, not with localeCompare', () => {
    const l = [
      { pos: 'a', id: '1' },
      { pos: 'B', id: '2' },
      { pos: 'V', id: 'z' },
      { pos: 'V', id: 'a' },
      { pos: '9', id: '3' },
    ];
    expect([...l].sort(comparePos).map((x) => `${x.pos}${x.id}`)).toEqual(['93', 'B2', 'Va', 'Vz', 'a1']);
  });

  it('MoveSubtask refuses a pos that is not a fractional index', async () => {
    const { admin } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('AddSubtask', { id: 's1', taskId: 't1', text: 'a', pos: 'V' });
    for (const pos of ['', 'V0', 'a-b', 'ž']) await expect(admin.w('MoveSubtask', { id: 's1', pos })).rejects.toThrow('fractional index');
  });
});

describe('notifications (data-model §12)', () => {
  const NOW = Date.parse('2026-11-20T08:00:00Z');
  const notes = (a: Actor, me: string, now = NOW) => computeNotifications({ state: a.engine.state, audit: a.engine.audit, views: buildTaskViews(a.engine.state), me, now });
  const kinds = (l: Notification[]) => l.map((n) => n.kind).sort();

  it('due soon and overdue: for the assignees, or for the creator if the task has no assignees; only status new or assigned', async () => {
    const { admin, petr, eva, sync } = await team();
    const soon = { at: '2026-11-21T08:00:00.000Z', allDay: false };
    const late = { at: '2026-11-19T08:00:00.000Z', allDay: false };
    await petr.w('CreateTask', { id: 'own', title: 'x', due: soon });
    await petr.w('CreateTask', { id: 'given', title: 'x', due: late });
    await petr.w('AddAssignee', { taskId: 'given', userId: eva.userId });
    await petr.w('CreateTask', { id: 'done', title: 'x', due: late });
    await petr.w('CompleteTask', { id: 'done', from: 'new' });
    await sync();
    expect(notes(petr, petr.userId).map((n) => `${n.kind}:${n.taskId}`)).toEqual(['due:own']);
    expect(notes(eva, eva.userId).filter((n) => n.kind === 'overdue').map((n) => n.id)).toEqual([`overdue:given:${late.at}`]);
    expect(notes(admin, admin.userId).filter((n) => n.kind === 'due' || n.kind === 'overdue')).toEqual([]);
  });

  it('overdue: a due time 1 minute in the past', async () => {
    const { petr } = await team();
    await petr.w('CreateTask', { id: 't1', title: 'x', due: { at: '2026-11-20T07:59:00.000Z', allDay: false } });
    expect(notes(petr, petr.userId).map((n) => n.kind)).toEqual(['overdue']);
  });

  it('notification IDs of due and overdue have the due time', async () => {
    const { petr } = await team();
    await petr.w('CreateTask', { id: 'late', title: 'x', due: { at: '2026-11-19T08:00:00.000Z', allDay: false } });
    expect(notes(petr, petr.userId).map((n) => n.id)).toEqual(['overdue:late:2026-11-19T08:00:00.000Z']);
  });

  // The read state of the notifications is kept by this ID: do not change it.
  it('the ID of a due soon notification is "soon:<taskId>:<due.at>" (data-model §12)', async () => {
    const { petr } = await team();
    await petr.w('CreateTask', { id: 'own', title: 'x', due: { at: '2026-11-21T08:00:00.000Z', allDay: false } });
    expect(notes(petr, petr.userId).map((n) => n.id)).toEqual(['soon:own:2026-11-21T08:00:00.000Z']);
  });

  it('due soon: within dueSoonDays, not later', async () => {
    const { petr } = await team();
    await petr.w('CreateTask', { id: 'in', title: 'x', due: { at: '2026-11-22T08:00:00.000Z', allDay: false } });
    await petr.w('CreateTask', { id: 'out', title: 'x', due: { at: '2026-11-22T08:00:01.000Z', allDay: false } });
    expect(notes(petr, petr.userId).map((n) => `${n.kind}:${n.taskId}`)).toEqual(['due:in']);
  });

  it('to verify: for verifiers and admins, not for users; the ID has the completer', async () => {
    const { admin, petr, vera, sync } = await team();
    await petr.w('CreateTask', { id: 't1', title: 'x' });
    const c = await petr.w('CompleteTask', { id: 't1', from: 'new' });
    await sync();
    expect(notes(vera, vera.userId).filter((n) => n.kind === 'verify').map((n) => n.id)).toEqual([`verify:${petr.userId}/${c.opId}`]);
    expect(notes(admin, admin.userId).filter((n) => n.kind === 'verify')).toHaveLength(1);
    expect(notes(petr, petr.userId).filter((n) => n.kind === 'verify')).toEqual([]);
  });

  it('new comment: for the assignees and the creator; mention: for the mentioned user', async () => {
    const { admin, petr, eva, vera, sync } = await team();
    await petr.w('CreateTask', { id: 't1', title: 'x' });
    await petr.w('AddAssignee', { taskId: 't1', userId: eva.userId });
    await sync();
    await vera.w('AddComment', { id: 'c1', taskId: 't1', text: 'a', mentions: [admin.userId] });
    await sync();
    expect(kinds(notes(petr, petr.userId))).toEqual(['comment']);
    expect(kinds(notes(eva, eva.userId))).toEqual(['assigned', 'comment']);
    expect(kinds(notes(admin, admin.userId))).toEqual(['mention']);
    expect(notes(vera, vera.userId)).toEqual([]);
  });

  it('returned for rework: for the assignees and the completer', async () => {
    const { admin, petr, eva, vera, sync } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('AddAssignee', { taskId: 't1', userId: eva.userId });
    await sync();
    await petr.w('CompleteTask', { id: 't1', from: 'assigned' });
    await sync();
    await vera.w('ReturnTask', { id: 't1', from: 'done', commentId: 'r1', text: 'Oprav' });
    await sync();
    expect(notes(petr, petr.userId).filter((n) => n.kind === 'returned')).toHaveLength(1);
    expect(notes(eva, eva.userId).filter((n) => n.kind === 'returned')).toHaveLength(1);
    expect(notes(admin, admin.userId).filter((n) => n.kind === 'returned')).toEqual([]);
  });

  it('assigned to you: only for the assigned user, not for own ops', async () => {
    const { admin, petr, eva, sync } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await admin.w('AddAssignee', { taskId: 't1', userId: petr.userId });
    await admin.w('AddAssignee', { taskId: 't1', userId: admin.userId });
    await sync();
    expect(kinds(notes(petr, petr.userId))).toEqual(['assigned']);
    expect(notes(eva, eva.userId)).toEqual([]);
    expect(notes(admin, admin.userId)).toEqual([]);
  });

  it('a superseded item of a Batch notifies its author; the applied items of the Batch do not count it', async () => {
    const { admin, petr, sync } = await team();
    await admin.w('CreateTask', { id: 't1', title: 'x' });
    await sync();
    const b = await admin.w('Batch', { ops: [{ type: 'AddAssignee', payload: { taskId: 't1', userId: petr.userId } }, { type: 'AddComment', payload: { id: 'c1', taskId: 'nope', text: 'a', mentions: [petr.userId] } }] });
    await sync();
    expect(notes(admin, admin.userId).map((n) => n.id)).toEqual([`superseded:${admin.keyId}/${b.opId}/1`]);
    expect(kinds(notes(petr, petr.userId))).toEqual(['assigned']);
  });

  it('verify is a state: it stays unread before the baseline', async () => {
    const { petr, vera, sync } = await team();
    await petr.w('CreateTask', { id: 't1', title: 'x' });
    await petr.w('CompleteTask', { id: 't1', from: 'new' });
    await sync();
    expect(unread(notes(vera, vera.userId), new Set(), '2100-01-01T00:00:00.000Z').map((n) => n.kind)).toEqual(['verify']);
  });
});
