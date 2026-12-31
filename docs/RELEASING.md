# Releasing

How versions, channels, and publishing work. Agents: never push, tag,
release, or publish without the owner's explicit go for that action.

> **Contributors: this is all you need.**
>
> - Do not bump any version number in a regular change or PR.
> - Do not add a version entry to `CHANGELOG.md`.
> - The maintainer bumps once, writes one changelog entry, and
>   releases. Everything below is the maintainer's checklist.

## Version policy

- **Commit every completed change.** Logical, split commits, one
  concern each.
- **Bump the version once per release, not per commit.** A version
  identifies a published artifact; bumping per local commit creates
  phantom versions that never exist on npm and splits the changelog
  into noise.
- A push that is only a backup (no release) needs no bump either.
  The version in the repo simply stays at the next release's number
  until that release is prepared.
- When preparing a release: one bump, one `CHANGELOG.md` entry
  summarizing the whole batch since the last release, publish and
  verify that version on npm, then create the tag and GitHub release.
  Do not announce on GitHub before npm users can install it.

## Packages and channels

Four npm packages, always version-synced:

- `muse-app` (repo root)
- `pi-muse-app` (built into `.packages/pi-muse-app`)
- `opencode-muse-app` (built into `.packages/opencode-muse-app`)
- `mcp-muse-app` (built into `.packages/mcp-muse-app`)

The Antigravity bundle (`agy-muse-app`) ships as a plugin bundle, not
an npm package, but its manifest version stays in sync.

Channels are npm dist-tags:

- `dev` — where new versions are published first.
- `latest` — promoted from `dev` once the version is verified.

Publishing a GitHub release also triggers
`.github/workflows/publish-packages.yml`, which publishes
`@shroomgaze/muse-app` to GitHub Packages. That is separate from the
public npm publish below, and is another reason to create the GitHub
release only after npm publishing succeeds: a staged/E409 npm failure
can burn the version, and GitHub should not already have a tag, release,
and Packages artifact for it.

## Preparing a release

1. Make sure `main` contains everything meant for the release, the
   working tree is clean, local `main` is not behind or diverged from
   `origin/main`, and `npm test` passes fully offline.
2. Bump the version in all six places:

   - `package.json`
   - `extensions/pi/package.json`
   - `extensions/opencode/package.json`
   - `extensions/mcp/package.json`
   - `extensions/antigravity/plugin.json`
   - `src/core/constants.mjs`

3. Add one `CHANGELOG.md` entry for the new version summarizing the
   batch (bullet list, user-facing). A test enforces the entry
   exists; the dashboard shows entries between the old and new
   version after an update.
4. Inspect the package contents before pushing the bump
   (`npm pack --dry-run` for the root package and the built extension
   packages). The root package includes `docs/` wholesale, so check
   for local/private files that are gitignored but present on disk.
5. Commit the bump + changelog and push. Pushing to `main` triggers
   the **Publish npm dev** workflow, which runs the tests on that
   exact commit and then publishes the new version to npm `dev`
   automatically; a push whose version is already on `dev` skips
   every package and moves nothing.
6. Verify the `dev` tags, then promote to `latest` (below).
7. Only after npm `latest` is verified, create the tag and GitHub
   release. Publishing that release triggers the GitHub Packages
   workflow; verify it afterwards.

## Release notes format

`CHANGELOG.md` is the single source; do not write separate notes.
Each version entry groups its bullets under `### Features`,
`### Improvements`, `### Fixes`, and `### Docs` headings, in that
order, skipping groups with nothing in them. The dashboard "What's
new" dialog renders the same groups.

- Tag and release title: `v<version>` (for example `v0.17.14`).
- Release body: that version's grouped changelog sections, copied
  as-is, then one update line:

  > Update from the dashboard, or run `muse-app update`.

- No auto-generated notes: releases are cut from direct commits, so
  GitHub's generated list adds noise the changelog already covers.

## Publishing to npm

The `dev` channel publishes without an npm token or interactive 2FA,
through npm trusted publishing (OIDC) from GitHub Actions. The
`latest` promotion is still a separate maintainer action with the
local `.tools/publish-npm.sh` helper (gitignored, not part of the
public repo). Keep a private backup of that helper outside the repo;
a fresh clone cannot recover it. Contributors never publish: changes
land through pull requests, and the maintainer cuts releases.

One-time setup, in the npm settings of each of the four packages
(`muse-app`, `pi-muse-app`, `opencode-muse-app`, `mcp-muse-app`),
under Trusted Publisher, add a GitHub Actions publisher:

- Organization or user: `shroomgaze`
- Repository: `muse-app`
- Workflow filename: `publish-npm-dev.yml`
- Environment: leave blank
- Allowed actions: allow direct `npm publish`; do not allow
  `npm dist-tag` for this workflow

For each release, pushing the bump commit to `main` runs the
**Publish npm dev** workflow
(`.github/workflows/publish-npm-dev.yml`) automatically: a test job
must pass on that exact commit before the publish job runs, and the
version and SHA are taken from the push itself. A push whose version
is already on `dev` skips all four packages, so ordinary pushes
publish nothing; only a version bump publishes. Manual dispatch
from `main` remains available for a `dry_run` check or a retry, with
the clean `X.Y.Z` version and the full commit SHA as inputs. The
workflow never touches `latest`.

```sh
.tools/publish-npm.sh stable   # promote the verified @dev version to @latest
```

What the dev publish guarantees
(`scripts/publish-npm-dev.mjs`, run by the workflow):

- Runs from `main` only (push or manual dispatch), for the exact
  commit checked out; refuses a dirty working tree or a commit other
  than the expected SHA.
- Verifies the version is synced in all six places plus the leading
  `CHANGELOG.md` entry, and that every manifest repository matches
  this repo (trusted-publishing provenance checks it).
- Preflights all four packages on the registry before publishing
  anything: the version must be new and newer than both `latest`
  and `dev`. Skips packages already tagged `dev` at this version so
  a partial publish can resume; refuses to retag an existing
  version automatically.
- Checks every tarball (`npm pack --dry-run`) for required files and
  forbidden paths (`.env`, cookies, databases, `scripts/`, tests)
  before publishing anything.
- Publishes with `--tag dev` only, strips any token-shaped
  environment so it cannot silently become a token publish, then
  polls the registry until each `dev` tag shows the new version and
  verifies `latest` did not move.
- `stable` requires all four `@dev` tags to already be at the
  version and asks for typed confirmation before promoting to
  `latest`.

Known npm trap: a version can be reserved by an invisible staged
publish (publish fails with E409 "previously staged version" while
`npm stage list` shows nothing). That version is unusable — bump all
six files, commit, push, and rerun. The script stops before
publishing the remaining packages so versions never skew.

If publishing stops partway or dist-tags skew, do not promote anything
to `latest` and do not create the GitHub release. Record which packages
and tags actually moved, fix the cause, and either finish the same
version on `dev` for all four packages or burn it and start the next
version. Never claim the release is live from a partial publish.

## After publishing

- Verify all four packages on npm: `latest` and `dev` both show the
  released version (`npm view <pkg> dist-tags`).
- Verify the GitHub release and tag exist and point at the release
  commit, and that the GitHub Packages workflow published the same
  version.
- Smoke-check one install path end to end (for example the Pi or
  OpenCode update flow from the dashboard Connect page).
- Report exactly what was published where; never claim a version is
  live from the publish exit code alone.
