# Changelog

## 0.5.1 — 2026-12-27 · DSH Go 2.3.3 and multi-seat Hive

This release includes the 0.5.0 preview features below.

- Restore Hive task completion on 2.3.0–2.3.3 with the verified peers helper. Check ownership against the full board, accept incremental updates and attach bounded speaker reports.
- Support multiple seats of one ACP engine with per-seat model selection, explicit host-folder mappings and reasoning levels when advertised. Keep independent launchers for 2.2.
- Explain busy and device-limit pairing errors. Allow removal of this device's registration after a second confirmation and a matching relay receipt. Keep local history.
- Separate in-flight history reads across turn transitions. Retry delayed final pages without resending prompts or duplicating completion alerts.
- Exercise the stock 2.3.3 AgentHub, native seat addition, board results and the local TokenWorks relay. Add 2.3.3 to the Node 22 and 24 CI matrix.

## 0.5.0 · Local preview

- Add DSH Go 2.2 native and external agent entry points, settings, task views and lifecycle integration.
- Add scoped task alerts, automatic connection recovery, optional HTTPS webhooks and read-only MCP counts.
- Support separate ACP model launchers and verify both stable and preview Hive helpers.
- Clear confirmed panel submissions without overwriting newer edits or losing failed drafts.

## 0.4.0 — 2026-12-17 · Remote workspaces and DSH Go 2.1 Hive

- Create desktop conversations from the panel or ACP and save workspace, model and visibility per account and computer.
- Support DSH Go 2.1 Hive seat creation, peer replies, assigned task results and interactive remote approval decisions.
- Report real session and workspace errors instead of a misleading login prompt. Keep DSH Go 2.0 compatibility.

- Show the source in remote model choices across the plugin panel and ACP. Keep the full route ID for model changes.
- Show subagent task cards on the current panel page and readable tool summaries in native chat. Recognize both direct tools and batches delegated through `run_code`. Keep child sessions out of the main catalog.

## 0.3.1 — 2026-12-17 · Public npm distribution

- Prepare `dsh-go-tokenworks` for the public npm registry and add DSH plugin discovery keywords.
- Use the same tested TGZ for npm and GitHub. Users can still import it locally in DSH Go.
- Keep the plugin runtime and desktop protocol from 0.3.0 unchanged.

## 0.3.0 — 2026-12-16 · Standalone plugin

Starting with this version, GitHub Releases ship a single TGZ. APK distribution has ended.

- Install one TGZ on stock DSH Go 2.0.0. Browse desktop sessions, send messages,
  manage pending requests and switch models in the TokenWorks remote panel.
- Sync recent history to the engine's private directory, scoped by account, computer and conversation.
- Add an optional custom ACP Agent for native history replay and conversation turns.
  Start the local connector only after explicit opt-in from the panel.
- Keep support for the community build's session source. Stock hosts no longer register legacy HTTP routes.

## 0.2.0 — 2026-12-16 · DSH Go 2.0.0

- Target DSH Go 2.0.0, DSH 0.3.0-rc.2 and the Android r17 runtime.
- Keep TokenWorks remote sessions visible across DSH, Codex, Claude Code and ACP.
  Use the shared ChatChrome and native DSH timeline, preserving the existing SQLite history.
- Refresh immediately on drawer open or resume, slow idle directory polling and pause in the background.
- Retry once when an authenticated connection drops during the first sync, respecting manual disconnects.
- Assemble a fresh arm64 runtime from the pinned upstream APK with the bundled plugin, bridge and profile setup.
- License the project's own code under GNU AGPL version 3 only (`AGPL-3.0-only`).
  Retain prior MIT notices and the upstream SDK and third-party license terms.
  The previously published `v0.1.0` and `v0.1.0+tw11` assets are unchanged.

## 0.1.0 — 2026-12-15

First public preparation.

### Added

- OIDC device-code login with DPoP-bound tokens (P-256), rotating refresh tokens, revocation.
- DSH LLM provider `tokenworks` (shown in the chat model picker as
  「中国科大 · 大模型公共服务平台」), streaming chat completions, reasoning effort,
  tool calls, usage.
- TokenWorks companion-v1 remote client: host discovery, enrollment (6-digit code),
  end-to-end encrypted relay, session list/read/prompt.
- Bundled @cloudbywu/dsh-ustc-iwan 0.1.8 host runtime (split proxy).
- dsh-go v1.9.2 patch (`dsh-go-patch/`):
  - bridge `ctx.dshGo.sessionSource(id, {title, list, open, prompt})` and the
    `/dsh-go/v1/session-sources` HTTP routes;
  - dsh_client session-source methods;
  - the ordinary drawer's 「远程会话」 section (workspaces and sessions tagged 「远程」);
  - RemoteSessionPage rendered with dsh-go's native chat components
    (ChatHeader, UserBubble, AssistantMessage/MarkdownBody, ToolRow/ToolGroup,
    NoticeRow, Composer).
- First-run onboarding now leads with USTC unified identity / 「中国科大 · 词元计划」 models and,
  after successful sign-in, asks whether to sign in to ustc-iwan (`0002-ustc-onboarding.patch`).
- The patched Android APK now embeds dsh-go-tokenworks 0.1.0 in its runtime rootfs
  and auto-enables it for the web profile on first launch (runtimeVersion suffix `-tw1`).
- Session-source item wire fields: `id, seq, time, turnId, streaming, toolName, callId,
  status, input, output, level` (optional; bounded and validated by the bridge).

### Known gaps

- Remote sessions keep the last 30 items (no history paging).
- companion-v1 does not translate reasoning; session-source does not map approvals,
  questions, or turn statistics yet.
- The richer tool fields were implemented but the test device did not reload the updated
  plugin mapping (local import of the same version did not replace the old import record).
- Prompt sending after the native Composer change was not re-tested; re-enrolment after
  reinstall works via the 6-digit code.
