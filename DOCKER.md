# muse-app container image

Container packaging for this fork of
[shroomgaze/muse-app](https://github.com/shroomgaze/muse-app)
(unofficial project, not affiliated with Muse). The image is built and
published to GitHub Container Registry by
[`.github/workflows/container.yml`](.github/workflows/container.yml):

```text
ghcr.io/maurerr/muse-app
```

## Run

```sh
docker run -d \
  --name muse-app \
  --restart unless-stopped \
  -p 127.0.0.1:18765:18765 \
  -v muse-app-data:/data \
  -e MUSE_APP_API_KEY=change-me \
  ghcr.io/maurerr/muse-app:latest
```

Then open the dashboard at <http://127.0.0.1:18765/admin> (default
password `admin`; change it in Settings), add a Muse account there, and
point OpenAI-compatible clients at `http://127.0.0.1:18765/v1` with the
API key above.

Or with Compose:

```yaml
services:
  muse-app:
    image: ghcr.io/maurerr/muse-app:latest
    restart: unless-stopped
    ports:
      - "127.0.0.1:18765:18765"
    environment:
      MUSE_APP_API_KEY: change-me
    volumes:
      - muse-app-data:/data

volumes:
  muse-app-data:
```

Notes:

- The gateway binds `0.0.0.0:18765` inside the container; the examples
  publish it on host loopback only. Set `MUSE_APP_API_KEY` (and change
  the dashboard password) before publishing it on a LAN or tunnel, and
  put TLS in front of it for anything beyond a trusted network.
- `/data` is the state directory (`MUSE_APP_DATA_DIR`): it holds
  `muse-app.db` with the saved Muse login, settings, and API keys.
  Treat the volume as a secret and back it up accordingly. The
  container runs as the unprivileged `node` user (uid 1000), so a bind
  mount instead of a named volume must be writable by uid 1000.
- Instead of adding the account in the dashboard, `MUSE_COOKIE` can be
  passed as an environment variable; it is a full account credential,
  so prefer a secret mechanism over a plain Compose file.
- CLI commands work through the entrypoint, for example
  `docker run --rm ghcr.io/maurerr/muse-app:latest --help`, or against
  the running container: `docker exec muse-app node bin/muse-app.mjs keys list`.

## Image tags

| Tag | Meaning |
| --- | --- |
| `latest` | Newest stable upstream release built by the workflow |
| `vX.Y.Z`, `X.Y.Z`, `X.Y`, `X` | A specific release (`X.Y`/`X` only for stable releases) |
| `nightly` | Current `main` after the nightly upstream sync |
| `nightly-YYYYMMDD` | The nightly build of that date (UTC) |
| `sha-<short>` | The exact `main` commit a nightly/manual build came from |

Images are multi-arch (`linux/amd64` + `linux/arm64`) with SBOM and
build provenance attestations.

## When images are built

- **Release**: publishing a release in this fork builds that tag.
- **Nightly** (`03:17` UTC): the workflow first merges
  `shroomgaze/muse-app` `main` into this fork's `main` (a merge conflict
  fails the run and opens a `ci-failure` issue), builds and smoke-tests
  the result as `nightly`, then builds any upstream release from the
  last 72 hours whose version image is not in GHCR yet — upstream
  releases do not trigger workflows in a fork, so this catch-up is what
  produces the `vX.Y.Z`/`latest` images for each upstream release.
- **Manual**: `workflow_dispatch` does the same as the nightly run,
  with options to skip the upstream sync or to (re)build one specific
  upstream release tag regardless of its age.

The upstream `publish-packages.yml` workflow (npm package under the
`@shroomgaze` scope) is guarded to run only in the upstream repository,
so fork releases publish only the container image.
