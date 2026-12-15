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

The dsh-go patch in `dsh-go-patch/` is a diff against
<https://github.com/ccch1mneyyy/dsh-go> at commit
`a043d6df6afbe773ac643c2e166096b5beec5675` (v1.9.2). The dsh-go source is not vendored
here; it is fetched and patched at build time.
