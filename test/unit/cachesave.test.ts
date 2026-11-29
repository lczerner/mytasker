// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// The schedule of the cache saves (src/app/cachesave.ts), with fake timers.
import { createCacheSaver, type Timers } from '../../src/app/cachesave';

function fakeTimers() {
  let now = 0;
  let next = 1;
  const pending = new Map<number, { at: number; f: () => void }>();
  const timers: Timers = {
    set: (f, ms) => (pending.set(next, { at: now + ms, f }), next++),
    clear: (id) => void pending.delete(id as number),
    now: () => now,
  };
  /** Moves the clock forward and runs the timers that are due. */
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...pending.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      pending.delete(due[0]);
      now = due[1].at;
      due[1].f();
      await flushPromises();
    }
    now = end;
    await flushPromises();
  };
  return { timers, advance, pending };
}

const flushPromises = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function setup(delayMs = 20_000, maxWaitMs = 120_000) {
  const ft = fakeTimers();
  let version = 1;
  const saves: number[] = [];
  const saver = createCacheSaver(
    async () => {
      saves.push(version);
    },
    { delayMs, maxWaitMs, version: () => String(version), timers: ft.timers },
  );
  return { ...ft, saver, saves, change: () => (version++, saver.changed()) };
}

describe('cache saver', () => {
  it('waits for a pause with no change (debounce)', async () => {
    const s = setup();
    s.change();
    await s.advance(19_000);
    expect(s.saves).toEqual([]);
    s.change();
    await s.advance(19_000);
    expect(s.saves).toEqual([]);
    await s.advance(1_000);
    expect(s.saves).toEqual([3]);
  });

  it('saves at the latest after the maximum wait, also if changes continue', async () => {
    const s = setup();
    for (let i = 0; i < 20; i++) {
      s.change();
      await s.advance(10_000);
    }
    // 200 s with a change each 10 s: a save at 120 s and a save 120 s after the next change.
    expect(s.saves.length).toBe(1);
    await s.advance(100_000);
    expect(s.saves.length).toBe(2);
  });

  it('does not save when nothing changed since the last save', async () => {
    const s = setup();
    s.change();
    await s.advance(20_000);
    expect(s.saves).toEqual([2]);
    s.saver.changed(); // a render with no new data
    await s.advance(20_000);
    await s.saver.flush();
    expect(s.saves).toEqual([2]);
  });

  it('flush saves at once and cancels the timer', async () => {
    const s = setup();
    s.change();
    await s.saver.flush();
    expect(s.saves).toEqual([2]);
    expect(s.pending.size).toBe(0);
    await s.advance(200_000);
    expect(s.saves).toEqual([2]);
  });

  it('saveNow saves at once, also with no change, and with its own function', async () => {
    const s = setup();
    const own: string[] = [];
    await s.saver.saveNow(async () => void own.push('with the known trust root'));
    expect(own).toEqual(['with the known trust root']);
    // The data did not change after saveNow: the next scheduled save does nothing.
    s.saver.changed();
    await s.advance(20_000);
    expect(s.saves).toEqual([]);
    await s.saver.saveNow();
    expect(s.saves).toEqual([1]);
  });

  it('runs the saves 1 after the other and tries again after a failed save', async () => {
    const ft = fakeTimers();
    let version = 1;
    let running = 0;
    let maxRunning = 0;
    let fail = true;
    const done: number[] = [];
    const saver = createCacheSaver(
      async () => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        await flushPromises();
        running--;
        if (fail) throw new Error('quota');
        done.push(version);
      },
      { delayMs: 1000, maxWaitMs: 5000, version: () => String(version), timers: ft.timers },
    );
    version++;
    await Promise.all([saver.flush(), saver.saveNow(), saver.saveNow()]);
    expect(maxRunning).toBe(1);
    expect(done).toEqual([]);
    fail = false;
    await saver.flush(); // the failed save did not count as saved
    expect(done).toEqual([2]);
  });

  it('dispose stops the timer', async () => {
    const s = setup();
    s.change();
    s.saver.dispose();
    await s.advance(200_000);
    expect(s.saves).toEqual([]);
  });
});
