# 0017. The design language of the Czerner Apps

- Status: accepted (owner, 2026-12-02, Q-35 to Q-43)
- Date: 2026-12-02

## Context

Úkoly (mytasker) and Systém vzdělávání (system-vzdelavani) are 2 apps of the same kind: 1 HTML file, offline, data in a shared folder. They had different colors, different status chips and different icons (emoji in this app). The owner made the design system "Czerner Apps" (a design system artifact). It gives both apps 1 design language. Only the app color (`signal`) and the 2 letters of the app mark are different. This app has the color teal and the mark `úk`.

## Decision

1. The new public repository `lczerner/czerner-apps-ui` has the parts that the apps use at build time: `tokens.css` (generated from `tokens.json`), `bundle.css` (the stylesheet of all components), the font files with `fonts.css`, and the icons as data (`icons.ts`). This app links it as `file:../czerner-apps-ui` and pins its commit in `.czerner-apps-ui-ref`, like `oplog-core` (AGENTS.md §7.1).
2. The fonts are a runtime asset (approved by the owner on 2026-12-02): IBM Plex Sans 400, 500, 600 and JetBrains Mono 500, 700, under the SIL Open Font License 1.1. The build inlines them as `data:` URLs. The CSP already permits `font-src data:`. `THIRD-PARTY-NOTICES.md` and the SBOMs list both fonts. The build check permits exactly the 2 URLs in the unchanged license text.
3. The UI uses the class names of the design system (the class map `adopting.md` of the design system): `appbar`, `sidenav`, `infobar`, `btn`, `chip`, `tag`, `task`, `column`, `drawer`, `dialog`, `popover`, `notice` and the others. `src/ui/styles.css` has only what the design system does not have, and uses only tokens.
4. Icons are inline SVG elements from the data of the package (`src/ui/Icon.tsx`), with no `innerHTML`: the CSP has Trusted Types. The emoji of the old UI (bell, alarm clock, comment, paperclip, waste basket) are gone.
5. The task drawer starts below the app bar, so that the bell, the user select and the search stay usable while a task is open. The design system has this rule (Q-38): the app bar is above the drawer, and the drawer starts at `--drawer-top`. This app sets the variable (`useDrawerTop()` in `TaskPanel.tsx`).
6. The theme is light. There is no dark theme yet (Q-40, owner, 2026-12-02).
7. The UI texts follow the text rules of the design system (Q-42): sentence case, no exclamation marks, no dash between clauses, verbs on buttons, toasts that say what happened, empty states that explain, and icons in place of text symbols. `test/unit/ui-text.test.ts` checks the texts of `src/ui/i18n.ts`. Exception: the status buttons "Hotovo" and "Zkontrolováno" keep their text (owner, Q-26). The arrow "→" between an old and a new value is a notation, not an icon.

## Consequences

- 1 more linked repository to pin, check out in the CI and keep in step. `scripts/linked-ref.mjs` handles both linked packages with the same rules.
- The app file is about 190 KB larger (the fonts and their notices).
- The e2e tests use the new class names.
- The Preact components stay in this app (Q-39, owner, 2026-12-02: not yet).
