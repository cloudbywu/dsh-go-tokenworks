# Publishing notes (maintainer)

The public repository has been staged locally. **Nothing is pushed until the owner gives
permission.** This page records the intended steps.

- Repository: `cloudbywu/dsh-go-tokenworks` (public)
- Default branch: `main`
- Tag / release: `v0.1.0`
- Release assets: `dsh-go-tokenworks-0.1.0.tgz`,
  `dsh-go-1.9.2-arm64-remote-session-source.apk`,
  `0001-remote-session-source.patch`, `0002-ustc-onboarding.patch`, `dsh-go.lock.json`, `SHA256SUMS.txt`.

## Preconditions

```sh
gh auth status            # cloudbywu, repo + workflow scopes
node --test test/auth.test.mjs test/adapter.test.mjs test/remote-unit.test.mjs
# checksum in dsh-go-patch/dsh-go.lock.json equals the committed patch
```

The large Android APK (>100 MB) is never committed to git; it is uploaded as a release
asset. The debug-signed APK is built from the dsh-go v1.9.2 commit in the lock file with
the patch applied and **with dsh-go-tokenworks 0.1.0 embedded in its runtime rootfs**; see
`dsh-go-patch/README.md`.

## Commands (run only after owner approval)

```sh
gh repo create cloudbywu/dsh-go-tokenworks --public --source . --remote origin \
  --description "dsh-go 的 TokenWorks（词元工坊）插件：学校模型、远程会话来源与原生远程对话界面"
git push -u origin main
git tag -a v0.1.0 -m "dsh-go-tokenworks v0.1.0"
git push origin v0.1.0
gh release create v0.1.0 --title "dsh-go-tokenworks v0.1.0" --notes-file release/v0.1.0.md \
  dsh-go-tokenworks-0.1.0.tgz \
  dsh-go-patch/dsh-go-1.9.2-arm64-remote-session-source.apk \
  dsh-go-patch/0001-remote-session-source.patch \
  dsh-go-patch/0002-ustc-onboarding.patch \
  dsh-go-patch/dsh-go.lock.json \
  release/SHA256SUMS.txt
```

Topics: `dsh-go`, `deepseek-harness`, `tokenworks`, `ustc`, `llm`, `android`.

## Pre-publish audit

- No credentials, cookies, tokens, names, student numbers, device serials or host names are
  in tracked files. `notes/` is ignored; it contains the personal verification captures.
- `dsh-go-patch/*.apk` and `*.tgz` are ignored (release assets instead).
- Verify that no device serial, student number, real name, host name or private project path appears in tracked files.
- The APK's package is debug-signed: do not replace the official release channel with it.
