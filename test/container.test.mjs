import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(ROOT, path), "utf8");

test("Dockerfile runs the gateway as a non-root user with persistent state", () => {
  const dockerfile = read("Dockerfile");
  const base = /^FROM node:(\d+)-alpine$/m.exec(dockerfile);
  assert.ok(base, "base image is a pinned Node Alpine major");
  assert.ok(Number(base[1]) >= 22, "Node major satisfies engines >=22");
  // Runtime files only, including the dashboard assets and the bundled
  // changelog the dashboard reads at runtime.
  for (const copied of ["bin", "src", "extensions", "docs/assets", "CHANGELOG.md", "package.json"]) {
    assert.match(dockerfile, new RegExp(`^COPY .*${copied.replace("/", "\\/")}`, "m"), `copies ${copied}`);
  }
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /^VOLUME \["\/data"\]$/m);
  assert.match(dockerfile, /MUSE_APP_DATA_DIR=\/data/);
  assert.match(dockerfile, /MUSE_APP_HOST=0\.0\.0\.0/);
  assert.match(dockerfile, /MUSE_APP_PORT=18765/);
  assert.match(dockerfile, /^EXPOSE 18765$/m);
  assert.match(dockerfile, /MUSE_APP_NO_BROWSER_COOKIE=1/);
  assert.match(dockerfile, /MUSE_APP_NO_UPDATE_CHECK=1/);
  assert.match(dockerfile, /^HEALTHCHECK [\s\S]*?\/healthz/m);
  assert.match(dockerfile, /^ENTRYPOINT \["node", "bin\/muse-app\.mjs"\]$/m);
  assert.match(dockerfile, /^CMD \["serve"\]$/m);
});

test(".dockerignore keeps secrets and local state out of the image", () => {
  const lines = read(".dockerignore").split(/\r?\n/).map((line) => line.trim());
  for (const ignored of [".git", "node_modules", ".env", "*.db", "*cookie*.txt"]) {
    assert.ok(lines.includes(ignored), `ignores ${ignored}`);
  }
  for (const kept of ["bin", "src", "extensions", "docs/assets", "Dockerfile"]) {
    assert.ok(!lines.includes(kept), `does not ignore ${kept}`);
  }
});

test("Container workflow publishes on release, nightly, and manual dispatch", () => {
  const workflow = read(".github/workflows/container.yml");
  assert.match(workflow, /^  release:\n    types: \[published\]$/m);
  assert.match(workflow, /^  schedule:\n    - cron: /m);
  assert.match(workflow, /^  workflow_dispatch:$/m);
  // Pull requests touching the image inputs build and smoke-test only:
  // path-filtered, and the login/push steps are skipped for them.
  assert.match(workflow, /^  pull_request:\n    paths:\n      - Dockerfile$/m);
  assert.match(workflow, /- \.github\/workflows\/container\.yml/);
  assert.match(workflow, /Build image for smoke test \(amd64, pull request\)/);
  assert.equal(workflow.match(/if: github\.event_name != 'pull_request'/g).length, 4);
  assert.match(workflow, /push: false/);
  assert.match(workflow, /packages: write/);
  // The image namespace follows the repository, so the same workflow
  // publishes ghcr.io/shroomgaze/muse-app here and the fork's image in
  // a fork, with no hardcoded owner.
  assert.ok(workflow.includes("ghcr.io/${GITHUB_REPOSITORY,,}"));
  assert.match(workflow, /platforms: linux\/amd64,linux\/arm64/);
  assert.match(workflow, /provenance: mode=max/);
  assert.match(workflow, /sbom: true/);
  // Smoke-tested before publishing, and release/nightly tags resolved
  // from the event rather than hardcoded.
  assert.match(workflow, /\/healthz/);
  assert.match(workflow, /\/v1\/models/);
  assert.match(workflow, /\$image:latest/);
  assert.match(workflow, /\$image:nightly/);
  // A release tag that disagrees with package.json must not publish
  // version tags for the wrong version.
  assert.match(workflow, /does not match package\.json version/);
});

test("Dependabot groups minor/patch action bumps into one PR", () => {
  const dependabot = read(".github/dependabot.yml");
  assert.match(dependabot, /package-ecosystem: github-actions/);
  assert.match(dependabot, /open-pull-requests-limit: 5/);
  assert.match(dependabot, /update-types: \["minor", "patch"\]/);
  assert.doesNotMatch(dependabot, /"major"/);
});

test("Docker docs describe the published image and state volume", () => {
  const dockerDocs = read("DOCKER.md");
  assert.match(dockerDocs, /ghcr\.io\/shroomgaze\/muse-app/);
  assert.match(dockerDocs, /\/data/);
  assert.match(dockerDocs, /MUSE_APP_API_KEY/);

  const readme = read("README.md");
  assert.match(readme, /ghcr\.io\/shroomgaze\/muse-app:latest/);
  assert.match(readme, /\[DOCKER\.md\]\(DOCKER\.md\)/);

  // The README links to DOCKER.md, so it must ship in the npm package
  // alongside the README or the link breaks for installed users.
  const pkg = JSON.parse(read("package.json"));
  assert.ok(pkg.files.includes("README.md"));
  assert.ok(pkg.files.includes("DOCKER.md"));
});
