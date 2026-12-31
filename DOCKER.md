# muse-app container image

The gateway and dashboard are also published as a container image to
GitHub Container Registry by
[`.github/workflows/container.yml`](.github/workflows/container.yml):

```text
ghcr.io/shroomgaze/muse-app
```

Unofficial project, not affiliated with Muse — see
[DISCLAIMER.md](DISCLAIMER.md).

## Run

```sh
docker run -d \
  --name muse-app \
  --restart unless-stopped \
  -p 127.0.0.1:18765:18765 \
  -v muse-app-data:/data \
  -e MUSE_APP_API_KEY=change-me \
  ghcr.io/shroomgaze/muse-app:latest
```

Then open the dashboard at <http://127.0.0.1:18765/admin> (default
password `admin`; change it in Settings), add a Muse account there, and
point OpenAI-compatible clients at `http://127.0.0.1:18765/v1` with the
API key above.

Or with Compose:

```yaml
services:
  muse-app:
    image: ghcr.io/shroomgaze/muse-app:latest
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
  `docker run --rm ghcr.io/shroomgaze/muse-app:latest --help`, or
  against the running container:
  `docker exec muse-app node bin/muse-app.mjs keys list`.
- Browser cookie import and the passive npm update check are disabled
  in the image (`MUSE_APP_NO_BROWSER_COOKIE=1`,
  `MUSE_APP_NO_UPDATE_CHECK=1`); update by pulling a newer image.

## Image tags

| Tag | Meaning |
| --- | --- |
| `latest` | Newest stable release |
| `vX.Y.Z`, `X.Y.Z`, `X.Y`, `X` | A specific release (`X.Y`/`X` only for stable releases) |
| `nightly` | Current `main`, rebuilt nightly |
| `nightly-YYYYMMDD` | The nightly build of that date (UTC) |
| `sha-<short>` | The exact `main` commit a nightly/manual build came from |

Images are multi-arch (`linux/amd64` + `linux/arm64`) with SBOM and
build provenance attestations. The image is smoke-tested before
publishing: the workflow starts it and checks `/healthz`, `/v1/models`,
and a dashboard asset.

## When images are built

- **Release**: publishing a GitHub release builds that tag and moves
  `latest` (stable releases only).
- **Nightly** (`03:17` UTC): builds current `main` as `nightly`, which
  also picks up base-image security updates between releases. A failed
  scheduled run opens a deduped `ci-failure` issue so it is not missed.
- **Manual**: `workflow_dispatch` does the same build as the nightly
  run, on demand.
- **Pull request**: changes to the Dockerfile, the workflow, or the
  files copied into the image trigger a build and smoke test only;
  nothing is pushed.
