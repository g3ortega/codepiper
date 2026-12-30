# Release CodePiper

The [Release workflow](../../.github/workflows/release.yml) builds a new archive on each run. A GitHub release and an npm release are separate.

| Trigger                                               | Result                                                                                         |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Manual run with `publish_to_npm=false` (default)      | The archive as the `npm-package` artifact                                                      |
| A `v*` tag that matches the version in `package.json` | A GitHub release with the archive and its SHA-256 file                                         |
| Manual run with `publish_to_npm=true`                 | A release on npm under `npm_dist_tag`, which defaults to `latest`. Use `next` for a prerelease |

## Prepare

- [ ] Change the version in [`package.json`](../../package.json) and complete the [changelog](../../CHANGELOG.md). Leave the npm version in the install instructions until the release is on npm.
- [ ] If the database or history cleanup changed, link the [backup steps](production-deployment.md#back-up-before-an-upgrade) from the release notes. The next release also drops the unused `event_bus_messages`, `event_bus_pending` and `event_bus_consumers` tables, whatever the cleanup settings are.
- [ ] Check that the `npm-publish` environment has an `NPM_TOKEN` that can publish `codepiper`.
- [ ] Check that `main` requires a pull request with one approval, an up-to-date branch and the `code`, `dashboard`, `site` and `package` checks, and does not allow force pushes.

## Test locally

Use a clean checkout with Node 24.22.1 and Bun 1.5.0.

```sh
bun run release:smoke
bun run security:deps
./node_modules/.bin/playwright install chromium
bun run test:integration
bun run --cwd packages/web test:e2e
```

Then test the archive itself and keep it.

```sh
(
  set -eu
  output=$(mktemp -d)
  bun run pack:smoke:full --out-dir "$output/npm-package"
  printf 'Local package in %s/npm-package\n' "$output"
)
```

[Check CodePiper](../../scripts/README.md) explains what each command covers.

## Release

- [ ] Wait for [CI](../../.github/workflows/ci.yml) on the commit: `code`, `dashboard`, `site`, `package`, `security`, and the compatibility jobs for Linux x64, Linux arm64 and Apple Silicon.
- [ ] Run **Actions → Release** without publishing. Download `npm-package` and check it.
- [ ] For a GitHub release, push the tag `v` plus the version.
- [ ] For npm, run **Release** again with `publish_to_npm=true` and the dist-tag you want.

The publish job checks the archive's SHA-256 against the package job of the same run. It publishes with provenance and without running install scripts.

## Check npm

Download the `npm-package` artifact of the run that published. In its folder, replace `X.Y.Z` and run:

```sh
(
  set -eu
  version='X.Y.Z'
  archive="codepiper-$version.tgz"
  shasum -a 256 -c "$archive.sha256"
  local_integrity=$(node -e '
    const bytes = require("node:fs").readFileSync(process.argv[1])
    const digest = require("node:crypto").createHash("sha512").update(bytes).digest("base64")
    console.log("sha512-" + digest)
  ' "$archive")
  registry=https://registry.npmjs.org
  published=$(npm view "codepiper@$version" dist.integrity --registry "$registry")
  test "$published" = "$local_integrity"
  npm view codepiper dist-tags --json --registry "$registry"
)
```

- [ ] Install that version as a new user. Run `codepiper --version` and `codepiper doctor`, and [sign in](production-deployment.md#first-sign-in).
- [ ] Change the npm version in [`release.ts`](../../packages/site/src/release.ts) and in the install instructions. Remove the "source checkout" notes for features that are now on npm.

## If a step fails

- **npm rejects the sign-in.** Check the environment, and the scope and expiry of the token.
- **You do not know if it was published.** Compare the integrity as above before you try again. A new run can build different bytes from the same commit.
- **The published version is broken.** Release a fix under a new version. Say which version is affected and whether its database can go back to an older one.
