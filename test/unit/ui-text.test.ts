// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// The UI texts follow the text rules of the design system (ADR 0017, Q-42): no dash between
// clauses, no exclamation marks, no text symbols as icons, no generic texts. The buttons "Hotovo"
// and "Zkontrolováno" are an owner decision (Q-26): they keep their text.
import { readFileSync } from 'node:fs';

// The string values of src/ui/i18n.ts (both languages).
const source = readFileSync('src/ui/i18n.ts', 'utf8');
const values = [...source.matchAll(/:\s*(['"])((?:(?!\1)[^\\\n]|\\.)*)\1/g)].map((m) => m[2]);

describe('UI texts (src/ui/i18n.ts)', () => {
  it('has the texts', () => {
    expect(values.length).toBeGreaterThan(500);
  });

  it('has no dash between clauses', () => {
    expect(values.filter((v) => / [–—] /.test(v))).toEqual([]);
  });

  it('has no exclamation marks and no text symbols as icons', () => {
    expect(values.filter((v) => /[!⚠✓✔▲▼×]/.test(v))).toEqual([]);
  });

  // A state can be "Hotovo" ("Done"). An empty state or a button cannot be only these words.
  it('has no generic texts', () => {
    expect(values.filter((v) => /^(Žádná data\.?|No data\.?|Žádné úkoly\.|No tasks\.|Potvrdit|Confirm|OK)$/.test(v))).toEqual([]);
  });
});
