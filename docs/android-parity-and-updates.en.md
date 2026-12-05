# Android feature parity audit and update operations

[简体中文](android-parity-and-updates.zh-CN.md)

## Scope and verdict

- Audit baseline: permanent fork `ikun-yinmie/edgeever`, `main`, base commit `c12e991b4`, including inspection of the current unreleased working-tree changes. This is not an acceptance report for upstream or a released installer.
- Android is the Expo / React Native app in `apps/mobile`; Electron packages `apps/web` with additional native bridges (see [packaging][packaging]). Features in a phone's Web/PWA browser are not native Android entry points.
- **Core note workflows exist, but not all Web/desktop features feasible on Android have been implemented.** “Present” below means a source-traceable entry point and handler, not device, cross-device, or cross-version acceptance.
- “Partial” separates viewing from editing; “missing” means no corresponding native entry point was found in the inspected mobile workspace, editor, pickers, and settings. “Platform-specific” is not a defect requiring a literal mobile port.

## Capability matrix

| ID | Capability | Web / desktop baseline | Android status, evidence, and boundary |
| --- | --- | --- | --- |
| A01 | Note CRUD, tags, pinning, Trash and restore | [Workspace][web-workspace] | **Present**: [workspace][workspace] and [editing screens][editors] connect the client, drafts, and local cache; this does not make every operation offline-capable. |
| A02 | Search, notebook/tag/task-status filters, sorting | [Workspace][web-workspace] | **Present**: [local mirror][mirror] and [list actions][actions] provide queries/controls; results depend on synchronized content. |
| A03 | Batch move, delete, pin; note merge | [Workspace][web-workspace] includes merge | **Partial**: [batch actions][actions] and [workspace][workspace] expose move/delete/pin; no native merge entry point was found. |
| A04 | Notebook hierarchy and management | [Workspace][web-workspace] creates/updates/deletes notebooks | **Partial**: browsing, filtering, and choosing a move destination exist; [workspace][workspace] and pickers do not wire notebook creation, renaming, deletion, or reordering. |
| A05 | Revision history and restore | [Workspace][web-workspace] | **Present**: [history screen][history] calls `listMemoRevisions` / `restoreMemoRevision`; it requires online requests. |
| A06 | Personal offline editing and sync | Web queue; desktop local database | **Present**: [SQLite mirror][mirror], [sync queue][queue], retry/conflict handling; this does not establish offline caching of all attachments, history, or shared content. |
| A07 | Rich text, Markdown source, format painter, table and paragraph tools | [Web editor][web-editor] exposes a fuller toolset | **Partial**: [mobile editor][editor] and [toolbar definitions][toolbar] expose image/attachment, handwriting, bold, lists/tasks, list indentation, quote, rule, and AI controls. Rendering a table does not supply full table tools; source switching, format painter, and complete paragraph controls are not at parity. |
| A08 | Visual mind-map, flowchart, and architecture editing | Editable on Web/desktop | **Partial**: [mobile editor][editor] includes a read-only X6 viewer; [workspace][workspace] `openRichEditor` explicitly blocks diagram editing and directs users to Web/desktop. |
| A09 | Image/file upload, download, preview, sharing | [Web editor][web-editor] embeds attachments | **Partial**: [file picker][upload], [editing screens][editors], [resource actions][resources], and [detail screen][detail] provide upload/save/share. Mobile editor `pdf`, `file`, and `pluginEmbed` are `false`; [compatibility conversion][attachment-content] turns PDF/file nodes into links. Embedded preview and identical structure after saving are not established. |
| A10 | Handwriting canvas | Shared document extensions | **Present**: [mobile editor][editor] inserts handwriting nodes and [template picker][templates] exposes canvas creation; strokes, IME interaction, and save/reopen still need device acceptance. |
| A11 | AI note/selection actions and configuration | Web/desktop manage models, providers, and instructions | **Partial**: [selection AI][ai] streams generation; an unconfigured model explicitly requires Web/desktop setup. Mobile settings do not provide complete model/provider/instruction management. |
| A12 | Templates | Web/desktop create, use, and manage | **Partial**: [template picker][templates] selects/uses templates and explicitly directs creation, editing, and deletion to the web app. |
| A13 | Public links, groups, internal sharing | Web/desktop sharing management | **Partial**: [workspace][workspace] provides public sharing; [sharing panel][sharing] manages groups/members and received/sent shares. The panel explicitly reads shared content online only, outside personal offline notes. |
| A14 | Note image export | Web/desktop export | **Present**: [detail screen][detail] generates PNG/JPEG, saves, and shares natively; this is not a restorable backup. |
| A15 | ZIP import/export; single-note Markdown/HTML/PDF export | [Backup settings][web-backup], [editor][web-editor] | **Missing**: no matching native entry point was found in the inspected mobile settings, detail menus, or editor; image export is not a substitute. |
| A16 | Account and advanced settings | [Web settings][web-settings] include account, administration, and integrations | **Partial**: [mobile settings][settings] expose account/security surfaces; this does not establish parity for site administration, MCP, storage, email, or backup configuration. |
| A17 | Plugins, custom themes, WebDAV automatic backup and similar host capabilities | [Web settings][web-settings] and plugin host | **Missing** native host/full configuration surfaces; mobile light/dark mode is not installable-theme parity. Server API/MCP availability does not supply native management UI. |
| A18 | Web clipping | Desktop browser extension | **Partial / platform-adapted**: [workspace][workspace] handles Android incoming shares and WeChat article capture; it does not run the desktop extension unchanged. |
| A19 | Tray, global shortcuts, desktop capture, data directories, Markdown directory mirror | [Electron main process][desktop] | **Platform-specific**: do not copy Electron APIs. Android alternatives can use share intents, system file pickers, and native integrations subject to permission/background limits. |

The working tree's arithmetic hints and paragraph-alignment Web/shared changes **do not establish matching Android UI or lossless round-trip acceptance**. A shared schema, converter, or responsive Web layout is not native parity evidence.

## Prioritized feasible backlog (recommendations, not delivered work)

- **P0: data and update trust boundaries.** Finish update integration and real old→new gates first; validate unsupported blocks, attachment links, offline queues, and account isolation across save/reopen and devices. Android third-party mirror downloads should first gain in-app downloading, trusted digest verification, and explicit installer handoff; do not describe an external-browser download as verified.
- **P1: frequent mobile operations.** Notebook CRUD/reordering, note merge with preview/confirmation; template and AI configuration management; touch-friendly heading/link/table/paragraph controls and source mode; Markdown/HTML/PDF export, then bounded ZIP backup/import with failure recovery. Reuse existing APIs while preserving conflict, permission, undo, and cancel semantics.
- **P2: complex adaptations.** Touch editing over the same diagram IR, native document previews, system-file authorization, and backup scheduling. A plugin/theme/automation host needs its own sandbox, permission, and background policy; do not promise unchanged desktop-plugin execution. Keep global shortcuts/tray within their platform boundary.

## Update sources, transport, and trust

### Implementation level inspected

- **Android working-tree code wires the new checker**: the [update provider][mobile-update] uses the [controller][mobile-flow] and [release parser][mobile-release]. Installed release builds can check for APKs independently of OTA enablement, shortly after launch and on foreground with a six-hour interval, or manually. The API request including JSON reading has a default ten-second timeout; failure becomes `error`, not “up to date.”
- **Android uses this fork's full APK, not upstream OTA/Google Play**: [app configuration][app-config] disables Expo Updates; the Android controller never falls back to OTA, and [download handoff][mobile-destination] accepts only this fork's exact APK URL. The API must describe a published stable release with exactly one matching arm64 APK, a valid digest and size. Comparison uses the actual APK filename version, supporting overall releases that reuse an older APK.
- **Android mirror selection and in-app byte verification are still missing**: digest presence/format is checked in the descriptor only; `Linking.openURL` delegates downloading to the browser without comparing downloaded bytes to that digest. Android installer signature checks are a separate boundary, not download-source/digest verification.
- **Desktop update routing is now wired into the main process in this working tree**: [preferences][preferences], [router][routing], [provider][provider], [settings card][update-ui], and `apps/desktop/src/main/index.mjs`. Tests cover the main-process call chain and mocked/harness request paths for Windows, Linux, and macOS; this is not evidence of a released client or a real old→new installation on any operating system.

### Desktop download-source contract

| `downloadSource` | Behavior |
| --- | --- |
| `auto` (default) | Without a valid in-app proxy, probe `gh-proxy.com` / `ghproxy.net` concurrently, rank only successfully completed bounded-byte probes by elapsed time, then fall back to GitHub. With a valid in-app proxy, preserve that proxy and use the GitHub origin rather than automatically adding a mirror. |
| `direct` | GitHub origin only, without third-party mirrors; **does not disable a configured in-app proxy**. |
| `gh-proxy` | Prefer `https://gh-proxy.com/`, then GitHub on failure, then the other mirror. |
| `ghproxy` | Prefer `https://ghproxy.net/`, then GitHub on failure, then the other mirror. |

- “Best” means successful probes among this round's candidate mirrors, not the fastest service nationwide or guaranteed sustained throughput. Current probes read at most 64 KiB with a default thirty-second deadline, accommodating a previously observed ~21-second cold response and cache results for the same asset for one minute. Slow cold starts can be excluded; direct is a fallback, not a simultaneously benchmarked candidate. Metadata reads also have timeout/size bounds.
- **Separate authoritative descriptors from mirrored bytes**: release discovery remains at `api.github.com/repos/ikun-yinmie/edgeever/releases/latest`, never mirror API/Atom descriptors. Desktop YAML may be mirrored only when checked against the authoritative API's SHA-256/size; without a digest it uses canonical transport only. Installers must retain trusted-metadata digest and platform-verification gates.
- Do not remove Windows' independent Ed25519 manifest/package verification or the complete SHA-512 check after Windows/Linux resume. macOS Squirrel.Mac's native installation path is not proven by Windows/Linux resumed-cache handoff. **This does not establish mirrored macOS or Android installer downloads.**
- Check `autoUpdater.netSession` proxy routing and every update request, not just the default session. Mirrors are for public release assets only: never forward login tokens, cookies, or private downloads. Third parties still see the IP, timing, and asset path. HTTPS and a checksum obtained from the same mirror do not independently authenticate the publisher.
- **The API can still block discovery**: canonical GitHub API timeouts or anonymous-rate-limit HTTP 403 responses are not fixed by asset mirrors. Report that the version could not be confirmed, not silently that it is current.

### Observed network boundaries

The accompanying read-only audit recorded these no-in-app-proxy samples (not rerun for this documentation task): `gh-proxy.com` returned HTTP 200 and 394 B for `latest-linux.yml`, with SHA-256 matching a freshly obtained canonical GitHub digest; an AppImage `bytes=0-4095` request returned 206 and 4096 B after about 21.45 seconds cold. `ghproxy.net` returned 200 once, then a subsequent request timed out at 25 seconds. Direct GitHub assets timed out at 20 seconds; the API was reachable but returned anonymous-rate-limit 403.

These point samples are not full-package downloads, a speed ranking, or an availability SLA; the cold sample exceeded the former six-second probe budget but is within the current thirty-second limit. Both services are public third parties, not fork-owned or official mainland-China hosting.

## Operation, disabling, and recovery

1. After upgrading desktop, confirm the download-source control actually exists in Client update. A Web UI update cannot give an older shell missing the preference field new main-process mirror capability. For mirror problems, pause a pausable download before selecting `direct`; check proxy settings separately if network-direct access is required. Disable automatic updates if necessary while retaining manual checks and diagnostics.
2. On Android, check manually from the settings system-information/update surface, confirm the prompt is for this fork, and open the exact APK download. There is currently no Android mirror selector, in-app progress/resume, or automatic overwrite installation. Canceling download/installation leaves the current version; opening a browser successfully is not a completed upgrade.
3. Before publishing, check package ID, ABI, actual APK version, increasing `android.versionCode`, and the installed/candidate signing certificates or valid signing lineage. The initial audit captured an unreleased `1.116.0` working tree. This release preparation aligns the root, desktop, and `expo.version` values at `1.117.0`, with Android `versionCode` `206`; updating metadata does not establish that packages were built or upgrade gates passed. Raising only the build code without changing the actual APK version will not notify users already on that version. The Play upload key is not the Play app-signing key; the fork does not automatically possess upstream signing authority. An incompatible signer under the same `org.edgeever.mobile` ID cannot overwrite the installation. **Do not “fix” it by uninstalling and losing unsynchronized data.**
4. Verify that backups restore, and handle unsynchronized drafts/queues first. Binary downgrade may be rejected, and migrated databases may not be backward-compatible; no automatic rollback guarantee was validated here. Prefer a corrected package with the same signing identity and a higher version code. Code rollback must target this change's files, not reset the collaborative working tree or overwrite it by syncing upstream.
5. Older documents such as [Android builds](mobile-build.md) still describe upstream EAS/Play workflows; they do not authorize this fork to publish to upstream channels. Use the actual build commit's configuration, [repository rules](../AGENTS.md), and audited signed assets. This audit does not mean a release or version bump has occurred.

## Pre-publication acceptance gates (record actual results)

- [ ] **Real wiring**: production provider, mirrored binary transfer, signed manifests, and proxy all use the intended session; isolated helpers/mocked responses alone are insufficient. Android settings actually use the fork checker, including with OTA disabled.
- [ ] **Failures and asset selection**: no proxy/configured proxy, all mirrors failing, timeout/403/404, wrong architecture, missing/tampered digest/signature, redirects, stale metadata, and a newer overall tag reusing older native assets. No false “current,” phantom upgrade, or silent acceptance of untrusted bytes.
- [ ] **USB real-device old→new**: follow `AGENTS.md`, without emulator substitution. Compare signer, version, and package ID first; retain login, offline drafts, pending attachments/queues, upgrade in place, then check launch, migrations, reopen, and reconnected sync. Example inspection tools are `apksigner verify --print-certs <APK>` and `adb shell dumpsys package org.edgeever.mobile`; these are not results executed in this task.
- [ ] **Content round trips and interaction**: Web→Android→Web PDF/files, tables, diagrams, handwriting, paragraph formatting, history/sharing permissions; Chinese IME, selection AI, camera/file permissions, PNG/JPEG sharing, process death, and reboot recovery. Read-only/degraded content must be explicit and saving must not silently damage data.
- [ ] **Real desktop upgrades in this release**: verify Windows manifest/full-package verification and installation separately from Linux AppImage resume/restart gates. Offline, pause, source switching, resume, and blocked sync must not bypass final verification or lose data. Client delivery in this release is limited to Windows, Linux, and Android; macOS and iOS are not built or published. Earlier macOS references describe existing mechanisms only.
- [ ] **Release evidence**: exact commit, old/new package versions, `versionCode`, digests, signing certificates, device/OS, and real outputs. Prepare complete assets under the repository release gates; keep the release Draft when gates fail.

**Initial-audit verification boundary**: at that point, `adb devices -l` found no available physical device, so APK installation, a real Android old→new upgrade, and data migration were unverified; real Windows/Linux cross-version installations were also unverified. The initial unit, main-process harness, build, and typecheck evidence does not substitute for native upgrade gates or describe the completion of later release work. Subsequent commit, build, deployment, signing, and gate results belong to the exact revision's Actions, release issue, and Release state. Until that evidence is complete, this is not a guarantee that existing users or automatic updates are unaffected.

[packaging]: ../apps/desktop/electron-builder.yml
[web-workspace]: ../apps/web/src/components/WorkspaceApp.tsx
[web-editor]: ../apps/web/src/components/EditorPane.tsx
[web-backup]: ../apps/web/src/components/settings/DataExportCard.tsx
[web-settings]: ../apps/web/src/components/settings/
[workspace]: ../apps/mobile/src/screens/WorkspaceScreen.tsx
[editors]: ../apps/mobile/src/screens/WorkspaceEditors.tsx
[actions]: ../apps/mobile/src/screens/WorkspaceActionSheets.tsx
[history]: ../apps/mobile/src/screens/WorkspaceRevisionHistory.tsx
[mirror]: ../apps/mobile/src/lib/local-mirror.ts
[queue]: ../apps/mobile/src/lib/sync-queue.ts
[editor]: ../apps/mobile/src/components/LocalTiptapEditor.tsx
[toolbar]: ../packages/shared/src/mobile-editor.ts
[upload]: ../apps/mobile/src/hooks/useMobileEditorUploadAsset.tsx
[resources]: ../apps/mobile/src/hooks/useMobileEditorResourceActions.ts
[attachment-content]: ../packages/shared/src/native-attachment-content.ts
[detail]: ../apps/mobile/src/screens/WorkspaceMemoDetail.tsx
[ai]: ../apps/mobile/src/hooks/useMobileSelectionAi.ts
[templates]: ../apps/mobile/src/components/MobileTemplatePicker.tsx
[sharing]: ../apps/mobile/src/components/MobileSharingPanel.tsx
[settings]: ../apps/mobile/src/screens/WorkspaceSettingsView.tsx
[desktop]: ../apps/desktop/src/main/index.mjs
[mobile-update]: ../apps/mobile/src/lib/mobile-update.tsx
[mobile-flow]: ../apps/mobile/src/lib/mobile-update-flow.ts
[mobile-release]: ../apps/mobile/src/lib/mobile-release.ts
[mobile-destination]: ../apps/mobile/src/lib/mobile-update-destination.ts
[app-config]: ../apps/mobile/app.json
[preferences]: ../apps/desktop/src/main/update-preferences.mjs
[routing]: ../apps/desktop/src/main/update-download-routing.mjs
[provider]: ../apps/desktop/src/main/update-release-provider.mjs
[update-ui]: ../apps/web/src/components/settings/DesktopUpdateCard.tsx
