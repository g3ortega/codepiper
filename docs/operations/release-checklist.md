# Release Checklist

Maintainer checklist for shipping a new `codepiper` npm release safely.

## Scope

Use this checklist for any public npm release from `main`.

## 1) Pre-Release (Local)

1. Confirm clean tree:

```bash
git status --short
```

2. Ensure version/changelog are ready:

- Update `package.json` version (`codepiper` package version).
- Update `CHANGELOG.md` with release notes.

3. Run the full gate:

```bash
bun run check
bun run build:web
bun run security:check
bun run pack:check:fast
bun run pack:smoke:full
```

The full package check needs tmux, Git and Playwright Chromium. Use `bun run pack:smoke:full --out-dir ../verified-package` with a new path to retain the archive that passes. The command fails if the destination already exists.

4. Validate install paths in a clean environment:

- npm global install path
- source checkout path

5. Validate target architectures before publishing:

- Linux `x64` (required)
- Linux `arm64` (required)
- macOS `arm64` (required)

Minimum smoke commands per target:

```bash
bun --version
tmux -V
codepiper doctor
codepiper daemon --help
```

## 2) Git Preparation

1. Merge release-ready changes into `main`.
2. Tag release:

```bash
git tag vX.Y.Z
git push origin main
git push origin vX.Y.Z
```

Tag push triggers `.github/workflows/release.yml` preflight + package artifact.

## 3) GitHub Release Workflow

Manual publish flow:

1. Open **Actions → Release**.
2. Run workflow:
   - `publish_to_npm`: `true`
   - `npm_dist_tag`: `latest` (or `next` for canary)
3. Ensure jobs pass:
   - `preflight`
   - `package`
   - `publish-npm`

Each workflow run tests a new archive under two temporary npm prefixes. The default and `--ignore-scripts` installs must load the CLI and daemon. The second install runs the parallel, terminal recovery and authenticated dashboard fixtures. A local npm dry run checks the archive name, version and SHA-512 integrity without connecting to the registry.

The package job uploads the tarball and its SHA-256 sidecar. The manual publish job downloads the artifact from that same run and compares its digest with the package job output. A missing or changed archive stops the job before authentication. The publish step passes that exact file to npm with install scripts disabled and [provenance enabled](https://docs.npmjs.com/generating-provenance-statements/). The tag workflow creates a GitHub release separately. Two different workflow runs can produce different archives.

## 4) Post-Publish Validation

1. Verify published version:

```bash
npm view codepiper@X.Y.Z version dist.integrity
```

Compare `dist.integrity` with the SHA-512 of the verified archive downloaded from the publish run.

```sh
node -e 'const hash = require("node:crypto").createHash("sha512"); console.log("sha512-" + hash.update(require("node:fs").readFileSync(process.argv[1])).digest("base64"))' ./codepiper-X.Y.Z.tgz
```

2. Validate fresh install from npm:

```bash
npm i -g codepiper@X.Y.Z
codepiper doctor
```

3. Start daemon and run smoke:

```bash
codepiper daemon --web
```

4. Confirm docs/version links if needed (README, changelog, release notes).

## 5) Rollback / Incident Response

If release is bad:

1. Do **not** unpublish stable versions unless absolutely necessary.
2. Deprecate bad version:

```bash
npm deprecate codepiper@X.Y.Z "Critical issue: use >=X.Y.Z+1"
```

3. Ship a hotfix patch (`X.Y.Z+1`) with explicit notes.
4. If tag was pushed in error and package not published, remove tag:

```bash
git tag -d vX.Y.Z
git push origin :refs/tags/vX.Y.Z
```

## 6) Release Workflow Requirements

Repository settings needed for npm publish job:

1. Configure `NPM_TOKEN` for the repository or `npm-publish` environment with publish permission for `codepiper`.
2. Confirm the public repository URL in `package.json` matches the repository running the workflow. Allow `id-token: write` only in the publish job for provenance.
3. Review approval rules for the `npm-publish` environment and required checks on `main`.

## 7) Notes

- Install Bun separately on the host.
- Keep `packages/web/dist` healthy in release checks (packaging guard enforces this).
- Runtime tarballs intentionally exclude demo/example sources (`*.example.ts`, `**/example.ts`, `**/demo.ts`).
- The publish job uses npm and the tested tarball. It authenticates with the existing token. The identity token for provenance serves a different purpose.
- CI auth preflight uses `npm whoami` against `https://registry.npmjs.org` before publish.
- `pack:smoke` requires npm registry connectivity to resolve package dependencies.
- On `ENEEDAUTH`, verify the configured environment, token scope and expiration. Never log its value.
- If platform support changes, update:
  - `README.md` platform matrix
  - `docs/operations/faq.md`
  - `docs/operations/production-deployment.md`

## 8) Rehearse without publishing

From a folder containing just the verified tarball, run the following with the exact filename. The command does not require registry access or credentials.

```sh
npm publish ./codepiper-X.Y.Z.tgz --dry-run --ignore-scripts --offline --provenance --registry=http://127.0.0.1:9/ --access=public --tag=local-check --json
```

Check the reported identity and integrity. Only a hosted release can establish registry permission and attest the build. Bun 1.5.0 rejects this package’s `publishConfig.provenance` setting during its publish dry run. Keep the package setting and use the manual workflow for delivery.

## 9) GitHub Packages vs npm Registry

This project publishes to the npm public registry (`https://registry.npmjs.org`), not GitHub Packages (`https://npm.pkg.github.com`).

- Use npm token auth (`NPM_TOKEN`) for `codepiper` public releases.
- Only configure GitHub Packages npm settings if you intentionally plan an additional private/org package distribution channel.
