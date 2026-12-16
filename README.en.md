# dsh-go-tokenworks

[![License: AGPL-3.0-only](https://img.shields.io/badge/License-AGPL--3.0--only-blue.svg)](LICENSE)

A community plugin for [dsh-go](https://github.com/ccch1mneyyy/dsh-go): sign in with a
university account, use the university model gateway inside dsh-go, and connect to the
TokenWorks desktop over an end-to-end encrypted relay. Remote workspaces and sessions are
listed in dsh-go's ordinary conversation drawer with a 远程 ("remote") tag and open in
dsh-go's **native chat UI**.

> This unofficial community project builds on [DSH Go](https://github.com/ccch1mneyyy/dsh-Go)
> by [ccch1mneyyy](https://github.com/ccch1mneyyy). The patches add TokenWorks remote sessions,
> local history and USTC onboarding.
> Use it only with accounts and services you are authorised to use.

## Repository layout

- `lib/` — the dsh-go plugin (OIDC device-code + DPoP login, LLM adapter, companion client,
  bundled iWAN host runtime, session-source HTTP routes).
- `dsh-go-patch/` — a source diff locked to dsh-go v2.0.0 (commit
  `1d00824abdc13aaec5f3e96c2fbe6e873042e27c`): the remote session-source API, routes,
  dsh_client methods, the 「远程会话」 drawer section, and the standard ChatScreen and ChatList.
- `vendor/` — third-party runtimes with their licenses.
- `docs/` — details, verification log, third-party notices, publishing notes.

## Features

- A DSH LLM provider `tokenworks` exposed as「中国科大 · 大模型公共服务平台」in the chat model
  picker. Streaming, tool calls, reasoning efforts, usage.
  The Settings → 模型 channel counter does **not** include plugin-registered providers, so it
  may say "0 available" while the provider works from the chat model picker.
- Remote TokenWorks desktop sessions: pairing with a 6-digit code, encrypted relay, workspaces
  and sessions shown in the normal drawer with the 远程 tag, opened with native markdown
  rendering, native tool rows and the native composer.
- Bundled @cloudbywu/dsh-ustc-iwan host runtime (local split proxy on 127.0.0.1:18118).
- OIDC device authorization (no password in the app), DPoP-bound tokens, rotating refresh
  tokens, revocation on logout; the personal model key stays in memory.

## Install

[Release v0.2.0](https://github.com/cloudbywu/dsh-go-tokenworks/releases/tag/v0.2.0) targets DSH Go 2.0.0. [Download the Android ARM64 APK](https://github.com/cloudbywu/dsh-go-tokenworks/releases/download/v0.2.0/dsh-go-2.0.0-arm64-remote-session-source.apk).

- `dsh-go-2.0.0-arm64-remote-session-source.apk` is the community build. It includes the 0.2.0 plugin and the Android r17 runtime, suffix `-tw13`. The same debug certificate allows an in-place upgrade from tw11 without clearing local history. Check the signature and version before installation. Uninstalling or clearing app data deletes local records.
- `dsh-go-tokenworks-0.2.0.tgz` is the standalone plugin. The remote drawer and native chat require the [matching patches and runtime](dsh-go-patch/README.md).

TokenWorks stays available above the selected DSH, Codex, Claude Code or ACP list. Remote conversations use the shared 2.0 ChatChrome, ChatList and Composer while keeping the existing account-scoped SQLite history and desktop pairing.

The first-run step 5 is now **「连接中国科大 · 词元计划」** (Connect USTC · Token Plan):
its primary button opens the embedded TokenWorks OIDC device-code sign-in (not DeepSeek),
and after sign-in asks **「登录 ustc-iwan 吗？」** — log in to ustc-iwan or skip straight into DSH Go.

Log in from the panel, then pick the model from the chat's top-right model button (not from
Settings → 模型).

Connect a desktop: TokenWorks desktop → Settings → Remote control → allow the mobile app;
dsh-go → All features → 词元远程 → refresh → pick the computer → request trust → compare the
6-digit code on the desktop → Trust. Connected workspaces/sessions then show up in the
conversation drawer with the 远程 tag.

In the current source build, signing in to remote access or restoring a login at engine startup
connects to a trusted online desktop when available. Tap 「远程」 in a conversation to manage
the connection. When disconnected, tap 「点此连接远程端」 in the drawer or conversation to
open the remote panel. First-time pairing still requires desktop confirmation.

The app syncs the latest 30 items of recent conversations at startup. Opening a chat reads
the saved page first, then follows the desktop. Scroll up to fetch older messages. History
stays in the app's private SQLite database across disconnects, logout and restarts, separated
by account and desktop. Clearing app data or uninstalling removes the database.

## Known limitations

- All 50 exported conversations are accessible. One PNG, JPEG or WebP can accompany a message. The model picker uses the desktop catalog.
- The desktop remains authoritative for approvals and questions. Elevation, incomplete approval details and desktop-only requests require desktop review.
- The current companion protocol does not export full reasoning, turn statistics, branching or arbitrary files. Truncated tool data is marked as an excerpt.
- Manual disconnect persists until you reconnect, sign in again, or restart the engine.
  There is no continuous background retry after a dropped connection.
- iWAN only ships a host runtime plus the native login step in the panel (no web settings UI).
- Secret keys live in 0600 files in the app-private PRoot directory (no Android Keystore).
- The adapter declares text input only; `openai-responses` models are skipped.
- The APK is debug-signed; uninstalling the official app clears app data.

## Development

```sh
npm run test:unit
node --test test/*.test.mjs   # companion-e2e needs local TokenWorks sources/relay
npm pack
git clone https://github.com/ccch1mneyyy/dsh-go && cd dsh-go
git checkout 1d00824abdc13aaec5f3e96c2fbe6e873042e27c
git apply ../dshgo-tokenwork-plugin/dsh-go-patch/0001-remote-session-source.patch
git apply ../dshgo-tokenwork-plugin/dsh-go-patch/0002-ustc-onboarding.patch
```

See [docs/VERIFICATION.md](docs/VERIFICATION.md) for the recorded test and device results,
[docs/DETAIL.md](docs/DETAIL.md) for details, and [dsh-go-patch/README.md](dsh-go-patch/README.md)
for build requirements and the wire contract.

## License

Copyright © 2026 dsh-go-tokenworks contributors

Unless otherwise indicated, the project's own code is licensed under the
[GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`).
The [source repository](https://github.com/cloudbywu/dsh-go-tokenworks) includes
the plugin, [upstream revision and patches](dsh-go-patch/) and
[build instructions](dsh-go-patch/README.md).

The upstream SDK, examples and third-party components retain their own licenses and
attributions. See [third-party notices](docs/THIRD-PARTY.md). The maintainer confirms that the original author authorized this v0.2.0 community release. The DSH Go name, logos
and mascots are outside the AGPL grant. Review the
[upstream asset terms](https://github.com/ccch1mneyyy/dsh-Go/blob/1d00824abdc13aaec5f3e96c2fbe6e873042e27c/ASSETS.md)
before redistributing a modified build. Earlier plugin releases distributed under MIT
retain their original grants.
