# dsh-go-tokenworks

TokenWorks is a standalone community plugin for [DSH Go 2.0 through 2.3.3](https://github.com/ccch1mneyyy/dsh-Go). One TGZ provides university sign-in, the model gateway, iWAN, desktop conversations and optional native chat via a custom ACP agent. No application build is required. Use only accounts, computers and services you are authorized to access.

## Install 0.5.1

Download [the GitHub release TGZ](https://github.com/cloudbywu/dsh-go-tokenworks/releases/download/v0.5.1/dsh-go-tokenworks-0.5.1.tgz) or run `npm pack dsh-go-tokenworks@0.5.1` to fetch the same archive from [npm](https://www.npmjs.com/package/dsh-go-tokenworks/v/0.5.1). Import the TGZ on Android without extracting it.

On DSH Go 2.3.3, use the same ACP engine in multiple Hive seats. Pick a different provider, model and host directory for each seat. Reasoning levels appear when the desktop advertises them or a school model matches the remote account's catalog. Save a default workspace, select a desktop workspace and bind a host folder under 目录映射. Only exact matches override the default. Stale or out-of-scope mappings block creation. The board shows the responding model's summary and optional self-reported checks. Add members through Hive itself.

To free this device's slot, disconnect, select 取消本机配对 and confirm the computer name. This preserves history. A future connection requires pairing again. Manage other devices on the desktop.

DSH Go 2.2 adds entry points in the drawer and chat header, external agent controls, a collapsible task dock, native settings, and the `/tw` and `/twtasks` commands. Existing panels remain available on older hosts. Configure a default workspace and copy a separate launcher for each initial model to add multiple TokenWorks agents to a Hive.

The activity panel keeps the latest 100 alerts for each account and computer, independently of the permanent chat history. Optional HTTPS webhooks only send a fixed event type and message. The URL is stored in the engine's private files without additional encryption. Quiet hours suppress outbound webhooks from 22:00 to 08:00 China time. Optional read-only MCP status sharing exposes counts and connectivity only. Both integrations are off by default. Alerts depend on a running engine and observed events. The host has no plugin API for system notifications or offline wakeups.

1. On Android, choose All features → Plugins → Installed → Import locally. Install and enable the TGZ. Restart the engine once active tasks finish.
2. Use TokenWorks to sign in and choose the university provider in the chat model picker. The remote mobile identity has its own sign-in.
3. Enable mobile remote access on the TokenWorks desktop. In the Remote PC panel, sign in to the same account, select your computer, request trust and verify the six-digit code on the desktop.
4. Open an existing session in the panel. You can page through history, send a message, switch models, stop a turn or handle simple requests. A single PNG, JPEG or WebP is supported when both peers offer images. The panel form accepts up to 2,000 characters within the host's 4 KiB submission limit.

DSH Go 2.0–2.3.3 refuse a local import if the package name already exists. A previous manually installed TGZ must be removed through plugin management first. The community APK bundles an older copy. Keep that installation intact to preserve private data. The TGZ cannot replace that bundled copy in place or migrate history between apps.

## Optional native chat

With a trusted computer connected, use **Copy ACP** in the remote panel. In DSH Go on the same host, choose Agent engine → Manage agents → Custom agents → Add agent, name it TokenWorks and paste the entire command. Select that agent in the engine picker to see its own session list. Resume an existing conversation for native history replay, tool rows and message entry. Use the remote panel to create a desktop conversation in a chosen workspace. Set a default workspace, initial model and ACP access scope before using New chat or Hive. The settings are scoped to the desktop and account. Use the panel or desktop for pending requests. Disable the connector in the panel when no longer needed. If the installation moves, copy a fresh command.

The connector is opt-in, listens only on a random loopback port and authenticates both processes using a private, per-engine secret. No credentials are copied to the clipboard. The plugin leaves custom Agent configuration entirely under user control.

## DSH Go Hive

The plugin can receive questions in existing conversations or create independent seats, answer a group and return work assigned to its seat via the verified DSH Go 2.1, 2.2 or 2.3 peers helper. Remote models do not get unrestricted access to the host MCP server. Ordinary approvals can be decided once or rejected, with privileged or incomplete requests left on the desktop.

Other agents may read conversations opened in the host. Prefer the ACP-created conversations scope, or limit access to a single workspace. The plugin panel still has access to all sessions the desktop exports. Close previously opened sessions before changing scope. The host may retain cached messages.

## History

A trusted online computer reconnects on engine startup. A manual disconnect blocks immediate reconnection. The plugin syncs the last 30 items in up to 50 recent sessions, two sessions at a time. History, including tool details, persists as unencrypted private files under `<DSH_HOME>/dsh-go/tokenworks-plugin/history/`, partitioned by account, PC and conversation. Signing out keeps these files. Close native conversations before changing accounts. The host can retain earlier catalog entries and displayed messages.

## Development

Run `npm run pack:plugin` to package the release. Run `npm run test:unit` and `DSH_STOCK_ROOT=/path/to/dsh-go-2.3.3 npm run test:stock`. The full suite additionally uses local TokenWorks desktop and mobile checkouts and their test relay. The TGZ contains the plugin source and bundled dependencies.

[Community release v0.2.0](https://github.com/cloudbywu/dsh-go-tokenworks/releases/tag/v0.2.0) was the last APK release. Its [source](https://github.com/cloudbywu/dsh-go-tokenworks/tree/v0.2.0) and release files remain available for existing users.

## License

Copyright © 2026 dsh-go-tokenworks contributors

Unless otherwise indicated, the project's own code is licensed under the
[GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`).
The [source repository](https://github.com/cloudbywu/dsh-go-tokenworks) includes
the plugin source, tests and packaging script.

The upstream SDK, examples and third-party components retain their own licenses and
attributions. See [third-party notices](docs/THIRD-PARTY.md). The maintainer confirms that the original author authorized this v0.2.0 community release. The DSH Go name, logos
and mascots are outside the AGPL grant. Review the
[upstream asset terms](https://github.com/ccch1mneyyy/dsh-Go/blob/1d00824abdc13aaec5f3e96c2fbe6e873042e27c/ASSETS.md)
before redistributing a modified build. Earlier plugin releases distributed under MIT
retain their original grants.
