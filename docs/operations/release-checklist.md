# Release CodePiper

A GitHub release and an npm publication are separate actions. The [Release workflow](../../.github/workflows/release.yml) packages a new archive on **each run**. Record the source commit, run URL and archive digest together.

| Trigger                                           | Result after successful checks                                                                                                   |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Manual run, `publish_to_npm=false` (default)      | Downloads available in the `npm-package` artifact.                                                                               |
| Push a `v*` tag matching the root package version | A GitHub release with the archive and its SHA-256 file.                                                                          |
| Manual run, `publish_to_npm=true`                 | Publication to the public npm registry using `npm_dist_tag`. The default is `latest`. Select `next` explicitly for a prerelease. |

## Prepare the candidate

- [ ] Update the version in the root [package.json](../../package.json) and describe changes in the [changelog](../../CHANGELOG.md). Keep the documented npm install version at the last verified release until publication succeeds.
- [ ] Include [backup and upgrade instructions](production-deployment.md#back-up-before-an-upgrade) for changes to SQLite or history cleanup. For this migration, call out removal of the obsolete `event_bus_*` delivery tables and the difference between disabling automatic cleanup and preventing schema changes.
- [ ] Check that the package repository URL matches the publishing repository. Confirm access to the `npm-publish` environment and a valid `NPM_TOKEN` with publish rights for `codepiper`. Never print its value.
- [ ] Check the candidate commit on `main`. Run the following in that checkout and resolve unexpected local changes before relying on test results.

```sh
git status --short
git rev-parse HEAD
node -p "require('./package.json').version"
```

## Rehearse locally

Use the [development prerequisites](../../README.md#prerequisites), npm registry access and the Chromium version paired with Playwright. The release workflow uses Node 24.22.1 and Bun 1.5.0. Run in an isolated checkout with disposable runtime state.

```sh
bun run release:smoke
bun run security:deps
./node_modules/.bin/playwright install chromium
bun run test:integration
bun run --cwd packages/web test:e2e
```

[Release smoke](../../scripts/release-smoke.sh) installs the locked dependencies, checks formatting, lint and types, runs Bun tests and the secret scan, builds the dashboard and checks the package and CLI. Its standalone onboarding step is opt-in. The [integration command](../../scripts/README.md) includes onboarding, restart, retention, model, dashboard and parallel scenarios.

Keep the tested archive in a new directory. `pack:smoke:full` uses the dashboard already built above. Rebuild it after any web changes.

```sh
(
  set -eu
  output=$(mktemp -d)
  bun run pack:smoke:full --out-dir "$output/npm-package"
  printf 'Local package in %s/npm-package\n' "$output"
)
```

The [package check](../../scripts/pack-runtime-smoke.mjs) compares an offline npm publish dry run with the archive name, version and SHA-512 integrity. It installs the same archive under two temporary prefixes, first normally and then with scripts disabled. The second installation runs the retention, parallel, terminal recovery and dashboard fixtures. A successful dry run cannot verify registry permissions or hosted provenance.

## Check the hosted runs

- [ ] Verify [CI](../../.github/workflows/ci.yml) on the candidate SHA. Review the quality and security jobs and all compatibility jobs (`ubuntu-latest`, `ubuntu-24.04-arm` and `macos-14`). The compatibility jobs run the shorter installation checks. The Linux quality job includes the full installed-package test and browser checks for the dashboard and docs.
- [ ] For a rehearsal under **Actions → Release**, leave `publish_to_npm` off. Confirm `preflight` and `package` pass and download `npm-package`. Inspect the archive and its `.sha256` file.
- [ ] When creating a GitHub release, use the exact tag `v` followed by the root package version. Check that the tag points to the approved commit before pushing it. The tag run validates the version and starts `github-release` after the package job.
- [ ] For npm, manually run **Release** on the approved ref. Confirm the checkout SHA, version and intended dist-tag. Select `publish_to_npm=true` only for an authorized publication. Review any `npm-publish` environment approval.

The `publish-npm` job verifies the filename and SHA-256 from the **same run's** package job before authenticating. It runs `npm whoami` and publishes the verified tarball with scripts disabled and provenance enabled. The environment token authenticates to npm. The job's `id-token: write` permission supports provenance.

## Verify what npm received

Download and unpack the `npm-package` workflow artifact from the **manual publish run**. Keep the `.tgz` intact. In the folder containing it and its checksum, replace `X.Y.Z` with the exact version, including any prerelease suffix.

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

- [ ] Confirm the expected dist-tag points to the published version. Check a fresh install of that exact version in a disposable account. Verify `codepiper --version` and `codepiper doctor`, then test the [first sign-in](production-deployment.md#first-sign-in) on an empty host.
- [ ] Update [the site's npm version](../../packages/site/src/release.ts), install examples, release notes and feature labels after confirming the release. Check the [site tests](../../packages/site/tests/releases.vitest.ts). The [site deployment](../../.github/workflows/deploy-site.yml) runs separately on relevant changes to `main` or manual dispatch.

## If a step fails

**Authentication failed.** Check the repository, `npm-publish` environment, token scope and expiration. Confirm the workflow targets `https://registry.npmjs.org`.

**Publication status is unclear.** Look up the exact version and compare its integrity with the archived publish input before considering a retry. If the bytes differ, preserve both records and investigate. A later package run can produce different bytes from the same commit.

**A published version is faulty.** Document the affected version, a verified alternative and any database compatibility limits. Prepare a corrected release with a new version. Coordinate any deprecation or dist-tag change with the maintainers. Follow the [restore procedure](production-deployment.md#restore-a-snapshot) before pairing an older daemon with existing data.
