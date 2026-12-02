# Tasks (mytasker)

Tasks is a task manager for a small team. It has no server. The app is 1 HTML file in a shared OneDrive folder. Each user opens it from the local copy of the folder in Edge or Chrome over `file://`. OneDrive syncs the changes between the computers.

- Each change is a signed, immutable JSON file (an op). Each computer checks all ops and computes the same state.
- No network access at runtime. The content security policy blocks it, and the build check verifies it.
- The UI is in Czech (the default) and English. Both languages use the name "Úkoly" for the app. The app contains a user guide (**Nápověda**) and an admin guide (**Příručka správce**).

![The board and an open task in the demo mode (synthetic data)](docs/readme/app.jpg)

## Constraints

- No server, no sync service, no push or email, no Microsoft Graph. The only shared infrastructure is a OneDrive folder that each computer syncs.
- Desktop Microsoft Edge or Google Chrome, version 137 or later (File System Access API, WebCrypto Ed25519).
- 1 self-contained `index.html`. All code, styles, guides and images are inside it.

## Quick start (development)

Requirements: Node.js 22 or later, Chromium for the build check and the browser tests, and the repositories `oplog-core` (the op-log core) and `czerner-apps-ui` (the design language of the Czerner Apps) next to this one:

```sh
git clone https://github.com/lczerner/oplog-core.git ../oplog-core
git -C ../oplog-core checkout "$(cat .oplog-core-ref)"   # the commit that this version uses
npm ci --prefix ../oplog-core
git clone https://github.com/lczerner/czerner-apps-ui.git ../czerner-apps-ui
git -C ../czerner-apps-ui checkout "$(cat .czerner-apps-ui-ref)"
npm ci --prefix ../czerner-apps-ui
```

```sh
make install      # install the dependencies
make check        # oplog-core and czerner-apps-ui checks, typecheck, tests (unit, property, simulation), build check, SBOM
make demo         # build the demo and print its URL (synthetic data in memory, nothing is saved)
npm run test:e2e  # browser tests
make release      # release package in release/app/ and SBOMs in release/sbom/ (clean tree at the tag v<version> only)
make sbom         # SBOMs only (runtime + build, CycloneDX, or SPDX with SBOM_FORMAT=spdx)
make help         # all targets
```

`make test-folder` makes a local test folder (`~/mytasker-test`) with a test package of the current tree. A test package is not a release (`docs/operations.md` §2).

### A different oplog-core folder

To use oplog-core from a different folder (for example a git worktree of oplog-core), set `OPLOG_CORE_DIR`. The path is relative to this folder. Use it for local work only, because `package.json` and the CI use `../oplog-core`. Do these steps after `make install`:

```sh
export OPLOG_CORE_DIR=../oplog-core-my-branch
npm ci --prefix "$OPLOG_CORE_DIR"   # if the folder has no node_modules (a new worktree)
make oplog-core-link   # link node_modules/oplog-core to OPLOG_CORE_DIR (again after each npm ci)
make check             # the oplog-core check uses OPLOG_CORE_DIR
```

`npm sbom` accepts only `../oplog-core`. Thus `make check` skips the SBOM checks with a warning, and `make sbom` and `make release` fail. The CI runs the SBOM checks. Before a release, run `unset OPLOG_CORE_DIR` and `make oplog-core-link`.

The same rules apply to the design package `czerner-apps-ui`: set `CZERNER_APPS_UI_DIR` and run `make czerner-apps-ui-link`.

## Deploy to OneDrive

1. Get the release files: `index.html`, `LICENSE`, `THIRD-PARTY-NOTICES.md`, `VERSION`, `SHA256SUMS`, and the archive `mytasker-<version>.zip` with the full installation (the folder `Ukoly` with all subfolders and these files in `app/`). Download them from the GitHub release, or run `make release` on a trusted computer (the files are then in `release/app/` and `release/`). Compare the SHA-256 of the archive with the value on the release page (`docs/operations.md` §2, "Admin check of a release").
2. Extract the archive on OneDrive or SharePoint. Or make a folder, for example `Úkoly`, with these subfolders: `app`, `roles/ops`, `roles/checkpoints`, `data/ops`, `data/checkpoints`, `data/files`, `enroll` (`release/create-folders.sh <root>` makes them).
3. Without the archive: copy the content of `release/app/` to `app/`.
4. Set the permissions:

| Folder | Write | Read | Content |
|---|---|---|---|
| `app/` | admins | all | The app, `trust-root.json`, `VERSION`, `SHA256SUMS` |
| `roles/` | admins | all | Users, keys, roles, settings |
| `data/` | all | all | Task ops, checkpoints, attachment files |
| `enroll/` | all | admins (if OneDrive permits it) | Access requests |

5. Share the folder with the team. Each user syncs it to the computer ("Vždy ponechat na tomto zařízení" is recommended).

## First admin and new users

1. The first admin opens `app/index.html`, selects the shared folder and clicks **Vytvořit novou instalaci**. The admin saves the key file in a personal folder (never in the shared folder). The key file is 1 master key file for all apps on `oplog-core` (ADR 0016). If the browser has one already, the admin unlocks it instead (**Vytvořit instalaci s tímto klíčem**). The app writes `app/trust-root.json` and shows its fingerprint.
2. A new user opens the app, clicks **Jsem nový uživatel / mám nový počítač**, creates a key and gets a fingerprint. The app sends the access request.
3. The admin compares the fingerprint by phone or in person, then approves the request in **Správa → Žádosti**.
4. Make a second root admin soon (`docs/operations.md` §4.1).

## Daily use

Each user opens `app/index.html` from the shared folder and unlocks the key with the passphrase. The guides in the app describe the work: **Nápověda** (the key `?`) for all users, **Příručka správce** for admins.

## Backup

- OneDrive keeps a version history and a recycle bin. A deleted or changed file can be restored.
- Copy the full shared folder to another safe place 1 time each month.
- Details: `docs/operations.md` §7.

## Limitations

- All users can read all data. The data in the shared folder is not encrypted.
- An admin can do everything, also replace the app file.
- The time of a change comes from the computer of its author. The app cannot check it.
- `app/index.html` is a supply-chain point. Copy only checked releases (the SHA-256 of the archive on the release page, then `SHA256SUMS`).
- All local HTML files in the browser share 1 storage origin (`file://`). The master key file and the cache are encrypted.
- Notifications show only while the app is open. No email or push.
- A lost key or passphrase cannot be restored. The admin approves a new key.
- The first start on a new computer with about 100 000 ops takes about 10 seconds (`docs/performance.md`).

The full list is in `docs/security-model.md`.

## Documents

| Document | Content |
|---|---|
| `docs/user-guide.md` | User guide (Czech). In the app: **Nápověda** or the key `?`. |
| `docs/admin-guide.md` | Admin guide (Czech). In the app: **Příručka správce** (admins only). |
| `docs/operations.md` | Build, release, installation, manual procedures, attachment purge, repair, backup. |
| `docs/performance.md` | Measurements with 5 000 tasks and about 100 000 ops. |
| `docs/architecture.md` | Architecture, folder layout, op lifecycle. |
| `docs/data-model.md` | Entities, op catalogue, permissions, status state machine, revert, notifications. |
| `docs/security-model.md` | Assets, protections, known limitations. |
| `docs/ui-wireframes.md` | Screens and keyboard. |
| `docs/decisions/` | Architecture decision records. |
| `docs/open-questions.md` | Questions and the decisions of the owner. |
| `AGENTS.md` | Instructions for coding agents and contributors, including the Git workflow (branches, pull requests, CI, SBOM, Dependabot). |

## License

MIT, see `LICENSE`. Copyright 2026, Lukáš Czerner. The bundled packages and their licenses are in `THIRD-PARTY-NOTICES.md`.
