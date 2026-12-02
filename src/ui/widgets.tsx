// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Small shared components.
import { fingerprint, isValidDisplayName, type TrustRoot } from 'oplog-core';
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Status } from '../domain/constants';
import { fold } from '../domain/text';
import { dueState, type Due } from '../domain/view';
import { useApp } from './ctx';
import { Icon, type IconName } from './Icon';
import { fmtDateTime, statusLabel, t } from './i18n';

/**
 * A busy flag for an action. The guard (isBusy) reads a ref, so 2 submits in the same tick
 * cannot both start (a state value is stale until the next render).
 */
export function useBusy(): [boolean, (b: boolean) => void, () => boolean] {
  const [busy, setState] = useState(false);
  const ref = useRef(false);
  const set = (b: boolean) => {
    ref.current = b;
    setState(b);
  };
  return [busy, set, () => ref.current];
}

/**
 * Runs 1 async action at a time. A call while an action runs does nothing and gives undefined.
 * Use it for each write, so that 2 fast clicks cannot write 2 ops.
 * Give the click event as `ev`: then the second click of a double click (detail 2 or more) also
 * does nothing. A fast write can end before that click, and the click can then hit a new control
 * at the same place (for example the bin of the next subtask).
 */
export function useOnce(): [boolean, <T>(f: () => Promise<T>, ev?: { detail: number }) => Promise<T | undefined>, () => boolean] {
  const [busy, setBusy, isBusy] = useBusy();
  const run = async <T,>(f: () => Promise<T>, ev?: { detail: number }): Promise<T | undefined> => {
    if (isBusy() || (ev && ev.detail > 1)) return undefined;
    setBusy(true);
    try {
      return await f();
    } finally {
      setBusy(false);
    }
  };
  return [busy, run, isBusy];
}

/** The status chip of each status (the design system, StatusChip): a ground, an icon and a word. */
const STATUS_CHIP: Record<Status, { kind: string; icon: IconName }> = {
  new: { kind: '', icon: 'circle' },
  assigned: { kind: 'chip-info', icon: 'user' },
  postponed: { kind: 'chip-warning', icon: 'pause' },
  done: { kind: 'chip-success', icon: 'check' },
  verified: { kind: 'chip-planned', icon: 'shield' },
  deleted: { kind: '', icon: 'trash' },
};

export function StatusBadge({ status }: { status: Status }) {
  const c = STATUS_CHIP[status];
  return (
    <span class={`chip status status-${status} ${c.kind}`}>
      <Icon name={c.icon} />
      {statusLabel(status)}
    </span>
  );
}

export function initials(name: string): string {
  const p = name.trim().split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] ?? '?') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}

/** A stable color index (0–7) from a string. A tag gets the class tag-<index + 1>. */
export function hue(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 8;
}

export function Avatar({ userId }: { userId: string }) {
  const { userName } = useApp();
  const name = userName(userId);
  return (
    <span class="avatar" title={name} role="img" aria-label={name}>
      {initials(name)}
    </span>
  );
}

export function TagChip({ tag, onRemove }: { tag: { id: string; name: string }; onRemove?: (e: MouseEvent) => void }) {
  return (
    <span class={`tag tag-${hue(tag.id) + 1}${onRemove ? ' tag-removable' : ''}`} title={tag.name}>
      {tag.name}
      {onRemove && (
        <button type="button" class="chip-x" onClick={onRemove} aria-label={t('task.tagRemove', { name: tag.name })}>
          <Icon name="x" />
        </button>
      )}
    </span>
  );
}

export function DueLabel({ due, status, short }: { due: Due | null; status: Status; short?: boolean }) {
  const { now, settings } = useApp();
  if (!due) return short ? null : <span class="muted">{t('task.dueNone')}</span>;
  const s = dueState({ due, status }, now, settings.dueSoonDays);
  return (
    <span class={`due ${s ?? ''}`}>
      <Icon name={s === 'overdue' ? 'alert' : s === 'soon' ? 'clock' : 'calendar'} />
      <span>
        {fmtDateTime(due.at, due.allDay)}
        {s && <span class="due-word"> · {t(s === 'overdue' ? 'due.overdue' : 'due.soon')}</span>}
      </span>
    </span>
  );
}

/** A modal dialog (native <dialog>: focus trap, Esc closes). */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ComponentChildren; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    // The control that opened the dialog gets the focus back when the dialog closes.
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    // If the opener is removed (for example a status button after the status change), the task panel gets the focus.
    const container = opener?.closest<HTMLElement>('.drawer') ?? null;
    if (!d.open) d.showModal();
    // The first control of the body gets the focus, not the close button of the header. An element
    // with autofocus (for example the safe button of a confirmation) keeps it.
    if (!d.querySelector('[autofocus]')) d.querySelector<HTMLElement>('.dialog-body :is(input, select, textarea, button, a[href]):not([disabled]):not([type="hidden"])')?.focus();
    const cancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    d.addEventListener('cancel', cancel);
    return () => {
      d.removeEventListener('cancel', cancel);
      // After the close, the opener can be gone: then its panel, if it is still there, else nothing.
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body && document.activeElement !== null) return;
        if (opener?.isConnected) opener.focus();
        else if (container?.isConnected) container.focus();
      });
    };
  }, []);
  return (
    <dialog ref={ref} class={wide ? 'dialog wide' : 'dialog'} aria-label={title}>
      <div class="dialog-head">
        <h2>{title}</h2>
        <button type="button" class="btn btn-ghost btn-icon" aria-label={t('task.close')} onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      <div class="dialog-body">{children}</div>
    </dialog>
  );
}

export interface PickItem {
  id: string;
  label: string;
}

/**
 * A search picker: a text field and a list of matches. Enter takes the first match.
 * `create` adds an item "new …" for a text that matches nothing (for tags).
 */
export function Picker({ items, onPick, label, create, onClose }: { items: PickItem[]; onPick: (id: string) => void; label: string; create?: (text: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const f = fold(q.trim());
  const list = useMemo(() => items.filter((i) => fold(i.label).includes(f)).slice(0, 12), [items, f]);
  const exact = items.some((i) => fold(i.label) === f);
  const choose = (id: string) => {
    onPick(id);
    onClose();
  };
  return (
    <div class="picker" onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
      <input
        ref={input}
        type="search"
        aria-label={label}
        placeholder={label}
        value={q}
        maxLength={40}
        onInput={(e) => setQ((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (list[0]) choose(list[0].id);
          else if (create && q.trim()) (create(q.trim()), onClose());
        }}
      />
      <ul class="picker-list">
        {list.map((i) => (
          <li key={i.id}>
            <button type="button" class="pick" onClick={() => choose(i.id)}>
              {i.label}
            </button>
          </li>
        ))}
        {create && q.trim() && !exact && (
          <li>
            <button type="button" class="pick create" onClick={() => (create(q.trim()), onClose())}>
              {t('task.tagNew', { name: q.trim() })}
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}

/**
 * A display name for display next to a fingerprint (root admins, access requests). A name that the
 * access request rule refuses (for example with bidirectional or control characters) shows as a
 * fixed text: it could change the visible order. Show the name in <bdi>, after the fingerprint.
 */
export const safeName = (displayName: unknown): string => (isValidDisplayName(displayName) ? displayName.slice(0, 80) : t('common.badName'));

/**
 * The root admins of a trust root: 1 line for each entry, the fingerprint first (left to right),
 * then the name isolated in <bdi>. Thus a name cannot look like a fingerprint or move it.
 */
export function RootList({ trustRoot }: { trustRoot: TrustRoot | null }) {
  return (
    <ul class="root-list small">
      {(trustRoot?.roots ?? []).map((r, i) => (
        <li key={i}>
          <code dir="ltr">{typeof r.keyId === 'string' ? fingerprint(r.keyId) : '?'}</code> <bdi>{safeName(r.displayName)}</bdi>
        </li>
      ))}
    </ul>
  );
}
