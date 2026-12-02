# Open questions

Each open question has a proposal. When the owner answers, the question moves to §2 with the answer and the date.

## 1. Open

The design language of the Czerner Apps (ADR 0017, 2026-12-02). The owner decides these questions. The same decisions apply to system-vzdelavani (its `docs/open-questions.md`, Q-D4 to Q-D13).

| ID | Question | Proposal |
|---|---|---|
| Q-38 | The design system puts the task drawer at the top of the window. It then covers the right part of the app bar (bell, user, language). This app starts the drawer below the app bar, and puts the app bar above the drawer (z-index), so that the notification list is not behind the drawer. Change the design system to this rule? | Yes. Change the Drawer component of the design system and `bundle.css`, then remove the rule from `src/ui/styles.css`. |
| Q-39 | The Preact components (Icon, the status chip, the dialog and so on) are copies in each app. Move them to `czerner-apps-ui`? The package then needs `preact` as a peer dependency. | Not now. Move them when both apps use the same components and props. |
| Q-40 | Dark theme: when, and where is the switch? | After the rewrite of both apps. A switch in the settings of each user, stored in the browser of the device, default light. |
| Q-41 | `bundle.css` has 2 defects in the app bar. A hovered button turns white (`.btn:hover:not(:disabled)` is more specific than `.appbar .btn:hover`), and the notification popover inside the app bar gets the dark button style. `src/ui/styles.css` corrects both. Correct them in the design system and the package? | Yes. Then remove the corrections from `src/ui/styles.css`. |
| Q-42 | The design system has rules for UI text: sentence case, no em dash, buttons are verbs, empty states explain, no exclamation marks. Apply them now or in a separate pull request? | A separate pull request, so that this change changes only the look. |
| Q-43 | The fonts are subsets (a "Modified Version" under OFL 1.1). The license files that came with the font packages (Fontsource, from the Google Fonts release) declare no Reserved Font Name, so the subsets can keep the names "IBM Plex Sans" and "JetBrains Mono". The upstream IBM Plex repository can declare the Reserved Font Name "Plex". The agent did not check that repository. Is the current use correct? | Yes, I think so: the files come from the Google Fonts release, and its license applies. The owner checks the upstream text 1 time. If it declares "Plex" for these files too, ship the Fontsource files without changes instead of subsets (about 60 KB more for each app). |

## 2. Answered

| ID | Question | Answer | Date |
|---|---|---|---|
| Q-35 | How do the apps get the CSS, the tokens and the icons of the design system "Czerner Apps": a copy in each app, or a shared package? | A shared package: the public repository `lczerner/czerner-apps-ui`, linked as `file:../czerner-apps-ui`, commit pinned in `.czerner-apps-ui-ref` (ADR 0017). | 2026-12-02 |
| Q-36 | The fonts IBM Plex Sans and JetBrains Mono (OFL 1.1) are a new runtime asset. Approved? | Yes. They are in `czerner-apps-ui`, in `THIRD-PARTY-NOTICES.md` and in the SBOMs. | 2026-12-02 |
| Q-37 | The same design in both apps? | Yes, the same design. Only the app color is different: teal for this app, blue for system-vzdelavani. | 2026-12-02 |
| A-1 | Reuse the core of an earlier app of the owner? | Yes. New shared repository `lczerner/oplog-core`, git dependency pinned to a commit. The earlier app migrates later. | 2026-11-19 |
| A-2 | Signature algorithm? | Ed25519. | 2026-11-19 |
| A-3 | The file `functions` with the first requirements? | Move to `docs/requirements-original.md`. | 2026-11-19 |
| A-4 | Name of the default git branch? | `master`. | 2026-11-19 |
| Q-2 | Can every user assign and unassign any user on any task? | Yes. | 2026-11-19 |
| Q-3 | Edge version in the team? | Edge 137 or later is acceptable. | 2026-11-19 |
| Q-6 | Can users edit a `verified` task? | No. Only comments. An admin reopens the task to change it. A `done` task is editable. | 2026-11-19 |
| Q-7 | Is the due date required? | No. The due date is optional and can be empty. | 2026-11-19 |
| Q-16 | Remotes of `oplog-core` and `mytasker`? | None yet. The owner creates them later. Until then, commit on `master` and use `file:../oplog-core`. | 2026-11-19 |
| Q-1 | Can all users read all tasks? | Proposal accepted: Yes. The task says so. Separate teams with secret tasks need separate shared folders. | 2026-11-19 |
| Q-4 | Flat or threaded comments? | Proposal accepted: Flat, with `@mentions` (ADR 0012). | 2026-11-19 |
| Q-5 | Can a user mark a `postponed` task done directly? | Proposal accepted: No. The task says "assigned or new". The user resumes the task first. The panel shows "Obnovit" for postponed tasks. | 2026-11-19 |
| Q-8 | Can a user delete a task that they created, also if it is assigned to other users or `done`? | Proposal accepted: Yes, as in the task. Only admins can restore it. | 2026-11-19 |
| Q-9 | Who gets the "returned for rework" notification? | Proposal accepted: All assignees, and the user who marked the task done. | 2026-11-19 |
| Q-10 | Do tags need colors? | Proposal accepted: Yes, automatic: 1 color from a fixed palette of 8, from the hash of the tag ID. No color setting in the first version. | 2026-11-19 |
| Q-11 | Does separation of duties apply (the user who marked a task done cannot verify it)? | No. Verifiers and admins can always verify, also their own work. There is no setting for this rule. | 2026-11-19 |
| Q-12 | Who can change `completedAt` after "Hotovo"? | Proposal accepted: The user who marked it done, and admins. Only while the status is `done`. | 2026-11-19 |
| Q-13 | After `RestoreTask`, which status does the task get? | Proposal accepted: The status before the deletion. The due date stays. | 2026-11-19 |
| Q-14 | Browser notifications on `file://`: can you test them in Edge on a managed computer? Group policy can block them. | Proposal accepted: Keep them optional and off by default. I add a test button in the settings. | 2026-11-19 |
| Q-15 | Drag and drop on the board? | Proposal accepted: Not in the first version. Status changes with buttons in the task panel. | 2026-11-19 |
| Q-17 | `enroll/`: OneDrive can usually not give "write but not read" to a folder. Is it acceptable that all users can read enrollment requests? | Proposal accepted: Yes. A request contains only a public key and a display name. No secret. | 2026-11-19 |
| Q-7a | If a due date has no time, when is the task due? | Proposal accepted: At 23:59 Europe/Prague on that day. The time is optional. | 2026-11-19 |
| Q-18 | How many users and how many tasks per year do you expect? | Proposal accepted: I test with 5 000 tasks and 100 000 ops, as in the task. | 2026-11-19 |
| Q-19 | Dark theme in the first version? | Proposal accepted: No. Light theme first. The CSS uses tokens, so a dark theme is a later, small change. | 2026-11-19 |
| Q-20 | Can an admin assign the `verifier` flag to themselves, and is every admin a verifier? | Proposal accepted: Admins can verify (the task matrix says so). The `verifier` flag is for non-admin users. | 2026-11-19 |
| Q-21 | Can the creator delete a `verified` task? | No. Only an admin can delete a `verified` task. | 2026-11-19 |
| Q-22 | Must the app store the folder handle? How to treat attachments that a browser runs as pages? | Store the handle. The owner accepts the risk (`docs/security-model.md` §4). Block attachments of HTML, SVG and similar types in the UI and in the replay. Download names of other types get `.txt` if the extension is not on the safe list. | 2026-11-19 |
| Q-23 | 3 new op-format rules from the security review of `oplog-core`: HLC limits (`hlc.t` ≤ the year 9999, `hlc.c` ≤ 2 147 483 647), only the canonical base64url text of `sig`, at most 32 levels of nesting. Also: no field `overwritten` in a `Revert` payload. | Approved. | 2026-11-19 |
| Q-24 | Any user can save a file under the next op number of another user and block all writes of that user forever. How to fix it? | Option A: change the chain rule in `oplog-core`. The chain follows the `prevHash` links, the numbers must increase but can have gaps, and files that are not validly signed ops of the author are skipped (integrity issue). The writer takes the smallest free number above its last valid op. | 2026-11-19 |
| Q-25 | Verified tasks stay forever, so the lists only grow. Must they show by default? | No. "Všechny úkoly" and "Vytvořené mnou" hide verified tasks and the board column "Zkontrolováno". The switch "Zobrazit zkontrolované (N)" or the status filter "Zkontrolováno" shows them. The sidebar counts do not count them. | 2026-11-19 |
| Q-26 | Czech proof-reading proposed new names for product terms. Which apply? | Status `new` stays "Nový". The buttons of status actions keep their text ("Hotovo", "Zkontrolováno"). The verifier role uses "kontrola": "Kontroluje úkoly", "Povolit kontrolu úkolů", "Zrušit kontrolu úkolů", "Změna práva kontroly". The view "Vytvořené mnou" is now "Vytvořil(a) jsem". | 2026-11-19 |
| Q-27 | The GitHub remotes exist (2026-11-20). What is the process now? | `master` is protected. All work on a branch, never on `master`. Push and pull requests only on the owner's command. A CI tests each pull request and `master`. `make sbom` writes the SBOM, and the SBOM is part of `make check`, the release and the CI. Dependabot checks the dependencies (version and security updates). `oplog-core` is a private repository: the CI checks out the commit of `.oplog-core-ref` with a read-only deploy key (`AGENTS.md` §7). Q-16 is replaced. | 2026-11-20 |
| Q-28 | `oplog-core` is now a public repository (2026-11-21). Does the CI still need the deploy key? | No. The CI checks out the commit of `.oplog-core-ref` from the public repository with no key and no secret (`AGENTS.md` §7.1). Thus the CI also runs for pull requests from forks and for Dependabot pull requests. After the merge of the pull request that removes the key from the CI, the owner deletes the deploy key in oplog-core and the secret `OPLOG_CORE_DEPLOY_KEY` (Actions secret and Dependabot secret) in mytasker. This row replaces the deploy key part of Q-27. | 2026-11-21 |
| Q-29 | A `Revert` of an old `AddAssignee` or `RemoveAssignee` also writes back the task status that the derived rule set at that time. Thus it can also clear the completion data and the verification data (audit finding M10). Must the replay change? | No. The replay and the inverse of `Revert` stay as they are. The Revert dialog lists each field that changes and shows a clear warning when the status, the completion data or the verification data change. | 2026-11-29 |
| Q-30 | Each app needs its own key file. Use 1 master key file for all apps, with a key for each app derived with HKDF from the master secret? Which `appId` has this app? | Yes (ADR 0016). The `appId` of this app is `mytasker`, and of system-vzdelavani `system-vzdelavani`. An `appId` must never change. No migration of data or keys: the old key file format stops working. | 2026-11-30 |
| Q-31 | Where does the app store the copy of the master key file? | In the shared IndexedDB database `oplog-keys`. All `file://` pages share 1 storage origin, so the user selects the file 1 time for all apps. | 2026-11-30 |
| Q-32 | 1 key for each app, or 1 key for each app and installation? | 1 key for each app. Installations of 1 app are not separated by the key. | 2026-11-30 |
| Q-33 | Minimum passphrase length? | The existing minimum of 12 characters stays. | 2026-11-30 |
| Q-34 | Name of the master key file? | `<name>.oplogkey.json`. | 2026-11-30 |
