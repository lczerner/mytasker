// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// When the app saves the encrypted cache (ADR 0006). 1 save encrypts the full cache on the main
// thread: with about 100 000 ops, it blocks the page for seconds (docs/performance.md). Thus the
// app saves seldom: after a pause with no change, at the latest after a maximum wait, when the
// page becomes hidden, and never when nothing changed since the last save. No DOM access.

/** Timer functions. The tests give fake timers. */
export interface Timers {
  set(f: () => void, ms: number): unknown;
  clear(id: unknown): void;
  now(): number;
}

const realTimers: Timers = {
  set: (f, ms) => setTimeout(f, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export interface CacheSaverOptions {
  /** The pause with no change before a save. */
  delayMs: number;
  /** The maximum time from the first unsaved change to the save, also if changes continue. */
  maxWaitMs: number;
  /**
   * A short text that changes when the content of the cache changes. If it is the same as at the
   * last successful save, the scheduled save does nothing.
   */
  version: () => string;
  timers?: Timers;
}

export interface CacheSaver {
  /** Tells the saver that the known data changed. It schedules a save. */
  changed(): void;
  /** Saves now if a save is scheduled or the data changed. For the page events hidden and pagehide. */
  flush(): Promise<void>;
  /**
   * Saves now with `save` (default: the normal save), also if nothing changed. For the save at
   * the start and after the confirmation of the trust root. It waits for a save that runs.
   */
  saveNow(save?: () => Promise<void>): Promise<void>;
  /** Stops the timer. A save that runs completes. */
  dispose(): void;
}

/** The default times of the app. */
export const CACHE_SAVE_DELAY_MS = 20_000;
export const CACHE_SAVE_MAX_WAIT_MS = 120_000;

export function createCacheSaver(save: () => Promise<void>, opts: CacheSaverOptions): CacheSaver {
  const timers = opts.timers ?? realTimers;
  let timer: unknown;
  /** The time of the first change after the last save, or null. */
  let firstChange: number | null = null;
  let saved: string | null = null;
  let disposed = false;
  /** All saves run 1 after the other. */
  let queue: Promise<void> = Promise.resolve();

  const stopTimer = () => {
    if (timer !== undefined) timers.clear(timer);
    timer = undefined;
  };

  const run = (f: () => Promise<void>, force: boolean): Promise<void> => {
    const next = queue.then(async () => {
      const v = opts.version();
      if (!force && v === saved) return;
      try {
        await f();
        saved = v;
      } catch (e) {
        // The cache is only an optimization: the next change tries again.
        console.warn('cache save failed:', (e as Error)?.message ?? e);
      }
    });
    queue = next;
    return next;
  };

  const due = (): Promise<void> => {
    stopTimer();
    firstChange = null;
    return run(save, false);
  };

  return {
    changed() {
      if (disposed) return;
      const now = timers.now();
      if (firstChange === null) firstChange = now;
      stopTimer();
      const wait = Math.max(0, Math.min(opts.delayMs, firstChange + opts.maxWaitMs - now));
      timer = timers.set(() => void due(), wait);
    },
    flush() {
      if (disposed) return queue;
      return due();
    },
    saveNow(f = save) {
      stopTimer();
      firstChange = null;
      return run(f, true);
    },
    dispose() {
      disposed = true;
      stopTimer();
    },
  };
}
