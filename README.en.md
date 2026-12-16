# dsh-go-tokenworks

TokenWorks 0.3.1 is a standalone community plugin for [DSH Go 2.0.0](https://github.com/ccch1mneyyy/dsh-Go). One TGZ provides university sign-in, the model gateway, iWAN, desktop conversations and optional native chat via a custom ACP agent. No application build is required. Use only accounts, computers and services you are authorized to access.

**From v0.3.0 onward, this project maintains the standalone plugin and ships one TGZ per release. APK distribution has ended.** Get the host app from [DSH Go upstream](https://github.com/ccch1mneyyy/dsh-Go/releases).

## Install

The [npm package](https://www.npmjs.com/package/dsh-go-tokenworks) and GitHub Release use the same TGZ. DSH Go indexes plugins separately. If your chosen catalog does not list the plugin yet, use the local import steps below.

1. [Download dsh-go-tokenworks-0.3.1.tgz](https://github.com/cloudbywu/dsh-go-tokenworks/releases/download/v0.3.1/dsh-go-tokenworks-0.3.1.tgz). Keep it compressed. The [release page](https://github.com/cloudbywu/dsh-go-tokenworks/releases/tag/v0.3.1) includes the SHA-256 digest.
2. Choose All features → Plugins → Installed → Import locally. Install and enable the TGZ. Restart the engine once active tasks finish.
3. Use TokenWorks to sign in and choose the university provider in the chat model picker. The remote mobile identity has its own sign-in.
4. Enable mobile remote access on the TokenWorks desktop. In the Remote PC panel, sign in to the same account, select your computer, request trust and verify the six-digit code on the desktop.
5. Open an existing session in the panel. You can page through history, send a message, switch models, stop a turn or handle simple requests. A single PNG, JPEG or WebP is supported when both peers offer images. The panel form accepts up to 2,000 characters within the host's 4 KiB submission limit.

DSH Go 2.0.0 refuses a local import if the package name already exists. A previous manually installed TGZ must be removed through plugin management first. The community APK bundles an older copy. Keep that installation intact to preserve private data. The TGZ cannot replace that bundled copy in place or migrate history between apps.

## Optional native chat

With a trusted computer connected, use **Copy ACP** in the remote panel. In DSH Go on the same host, choose Agent engine → Manage agents → Custom agents → Add agent, name it TokenWorks and paste the entire command. Select that agent in the engine picker to see its own session list. Resume an existing conversation for native history replay, tool rows and message entry. Create new sessions on the desktop. Use the panel or desktop for pending requests. Disable the connector in the panel when no longer needed. If the installation moves, copy a fresh command.

The connector is opt-in, listens only on a random loopback port and authenticates both processes using a private, per-engine secret. No credentials are copied to the clipboard. The plugin leaves custom Agent configuration entirely under user control.

## History

A trusted online computer reconnects on engine startup. A manual disconnect blocks immediate reconnection. The plugin syncs the last 30 items in up to 50 recent sessions, two sessions at a time. History, including tool details, persists as unencrypted private files under `<DSH_HOME>/dsh-go/tokenworks-plugin/history/`, partitioned by account, PC and conversation. Signing out keeps these files. Close native conversations before changing accounts. The host can retain earlier catalog entries and displayed messages.

## Development

Run `npm run pack:plugin` to package the release. Run `npm run test:unit` and `DSH_STOCK_ROOT=/path/to/dsh-go-2.0.0 npm run test:stock`. The full suite additionally uses local TokenWorks desktop and mobile checkouts and their test relay. The TGZ contains the plugin source and bundled dependencies.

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
