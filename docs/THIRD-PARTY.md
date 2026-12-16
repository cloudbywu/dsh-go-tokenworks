# Third-party notices

This repository redistributes the following third-party components. Their license files
are kept next to the copied files.

- **@cloudbywu/dsh-ustc-iwan 0.1.8** — MIT, Copyright cloudbywu. The Host runtime is
  vendored (unmodified) under `vendor/dsh-ustc-iwan/`; its LICENSE is included.
  Its optional settings web UI (with the `yaml` dependency) is not included.
  Upstream: <https://github.com/cloudbywu/dsh-ustc-iwan>.
- **tokenworks-mobile `packages/channel-core`** — MIT, Copyright (c) 2026 TokenWorks
  contributors. Its WebAssembly channel implementation is vendored under
  `vendor/channel-core/` (LICENSE included; test vectors included).
- **tokenworks-mobile `packages/companion-protocol`** — MIT, Copyright (c) 2026
  TokenWorks contributors. The companion protocol build (codec / validation / state) is
  vendored under `vendor/companion-protocol/` (LICENSE included).

The vendored tokenworks files are unmodified copies from the tokenworks-mobile
repository. Protocol descriptions from its `docs/protocol/` directory (companion-v1,
pairing, relay, auth, chat, remote-trust) were used as the implementation reference.

## DSH Go and the integration patches

The patches modify [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) by
[ccch1mneyyy](https://github.com/ccch1mneyyy), pinned to
[v2.0.0, commit 1d00824](https://github.com/ccch1mneyyy/dsh-Go/tree/1d00824abdc13aaec5f3e96c2fbe6e873042e27c).
The dsh-go-tokenworks contributors added TokenWorks remote sessions, local
history and USTC onboarding in December 2026. This is a community modification.

DSH Go's [license](https://github.com/ccch1mneyyy/dsh-Go/blob/1d00824abdc13aaec5f3e96c2fbe6e873042e27c/LICENSE)
is the GNU Affero General Public License v3. The upstream SDK and examples
remain under MIT. Preserve individual file notices and the upstream
[third-party notices](https://github.com/ccch1mneyyy/dsh-Go/blob/1d00824abdc13aaec5f3e96c2fbe6e873042e27c/THIRD_PARTY_NOTICES.md).
The project name, logos and mascot artwork are subject to the separate
[asset terms](https://github.com/ccch1mneyyy/dsh-Go/blob/1d00824abdc13aaec5f3e96c2fbe6e873042e27c/ASSETS.md).

## Retained notices

The following MIT notice covers the upstream SDK and its copies in the
bundled SDK tooling. It also preserves the notice for project code previously
distributed under MIT, including the plugin at
[commit d9b3c38](https://github.com/cloudbywu/dsh-go-tokenworks/tree/d9b3c389cfd60ea3b6bb187c03871aefc9e4f69f).
The current project license is in [LICENSE](../LICENSE).

```text
MIT License

Copyright (c) 2026 DSH-TUI (ccch1mneyyy)
Copyright (c) 2026 dsh-go-tokenworks contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
