# Publishing the standalone plugin

Starting with v0.3.0, maintain the plugin on `main` and attach exactly one versioned TGZ to each GitHub Release. Publish the SHA-256 in the release notes. GitHub generates its own source links. Do not upload APKs, application patches, runtime bundles or signing files. Leave historical releases intact.

## Before tagging

1. Update the version in `package.json`, both READMEs, the changelog and `release/vX.Y.Z.md`. Check the upgrade instructions and supported host revision.
2. Run `npm run test:unit`. Run `npm run test:stock` with `DSH_STOCK_ROOT` set to an unmodified DSH Go checkout. For end-to-end coverage, run `npm test` with the TokenWorks test checkouts and relay available.
3. Run `npm run pack:plugin` from a clean checkout. The script validates the TGZ contents and prints its SHA-256. Verify the packed entry point and ACP launcher with the stock SDK as in CI.
4. Keep the license, bundled vendor notices and [third-party acknowledgments](THIRD-PARTY.md). Review the exact staged files for personal data, local paths and credentials.
5. Push the tested source to `main`. Check CI and tag that commit. The release notes should identify the source tag, plugin filename, SHA-256 and any untested behavior.

## Publish

Use an explicit asset path. The following example assumes the tag has been pushed and the release notes contain the digest of the actual file.

```sh
version=$(node -p "require('./package.json').version")
tag="v$version"
file="dist/$tag/dsh-go-tokenworks-$version.tgz"
gh release create "$tag" --verify-tag --draft --title "dsh-go-tokenworks $tag" --notes-file "release/$tag.md" "$file"
gh release view "$tag" --json assets,targetCommitish
gh release edit "$tag" --draft=false --latest
```

Download the published TGZ into a separate directory. Verify the hash, the single attached file and the tag target. The [v0.2.0 tree](https://github.com/cloudbywu/dsh-go-tokenworks/tree/v0.2.0) preserves the previous Android distribution materials.
