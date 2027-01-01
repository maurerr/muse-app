import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  PACKAGES,
  assertNpmVersion,
  assertPackContents,
  assertRepositoryMatches,
  assertVersionSync,
  compareSemver,
  decidePackageAction,
  normalizeRepositoryUrl,
  parseArgs,
} from "../scripts/publish-npm-dev.mjs";

test("dev publish covers exactly the four synced packages", () => {
  assert.deepEqual(
    PACKAGES.map((pkg) => pkg.name),
    ["muse-app", "pi-muse-app", "opencode-muse-app", "mcp-muse-app"],
  );
});

test("decidePackageAction publishes only a new version newer than both channels", () => {
  const base = { name: "muse-app", version: "0.22.0", versions: ["0.21.0"] };
  assert.equal(
    decidePackageAction({ ...base, distTags: { latest: "0.21.0", dev: "0.21.0" } }).action,
    "publish",
  );
  assert.throws(
    () => decidePackageAction({ ...base, version: "0.21.0", distTags: { latest: "0.20.0", dev: "0.20.0" } }),
    /already exists.*refusing to retag/,
  );
  assert.throws(
    () => decidePackageAction({ ...base, distTags: { latest: "0.22.0", dev: "0.21.0" } }),
    /not newer than latest/,
  );
  assert.throws(
    () => decidePackageAction({ ...base, distTags: { latest: "0.21.0", dev: "0.23.0" } }),
    /not newer than dev/,
  );
});

test("decidePackageAction skips a package already on dev so partial publishes resume", () => {
  assert.equal(
    decidePackageAction({
      name: "muse-app",
      version: "0.22.0",
      distTags: { latest: "0.21.0", dev: "0.22.0" },
      versions: ["0.21.0", "0.22.0"],
    }).action,
    "skip",
  );
  assert.throws(
    () =>
      decidePackageAction({
        name: "muse-app",
        version: "0.22.0",
        distTags: { latest: "0.21.0", dev: "0.22.0" },
        versions: ["0.21.0"],
      }),
    /registry has no such version/,
  );
});

test("version sync, semver, npm floor, and argument guards", () => {
  assert.equal(compareSemver("0.22.0", "0.21.9"), 1);
  assert.equal(compareSemver("1.0.0", "1.0.0"), 0);
  assert.doesNotThrow(() => assertVersionSync({ a: "0.22.0", b: "0.22.0" }, "0.22.0"));
  assert.throws(() => assertVersionSync({ a: "0.22.0", b: "0.21.0" }, "0.22.0"), /Version sync failed/);
  assert.throws(() => assertVersionSync({ a: "0.22.0-dev.1" }, "0.22.0-dev.1"), /clean X\.Y\.Z/);
  assert.doesNotThrow(() => assertNpmVersion("11.5.1"));
  assert.throws(() => assertNpmVersion("11.5.0"), /too old for trusted publishing/);
  assert.deepEqual(parseArgs(["--version", "0.22.0", "--expected-sha", "a".repeat(40), "--dry-run"]), {
    version: "0.22.0",
    expectedSha: "a".repeat(40),
    dryRun: true,
    help: false,
  });
  assert.throws(() => parseArgs(["--expected-sha", "abc"]), /40-character/);
  assert.throws(() => parseArgs(["--tag", "latest"]), /Unknown argument/);
});

test("repository guard accepts equivalent GitHub URLs and rejects others", () => {
  assert.equal(
    normalizeRepositoryUrl("git+https://github.com/shroomgaze/muse-app.git"),
    "https://github.com/shroomgaze/muse-app",
  );
  assert.doesNotThrow(() =>
    assertRepositoryMatches(
      "pi-muse-app",
      { repository: { url: "https://github.com/shroomgaze/muse-app", directory: "extensions/pi" } },
      "git@github.com:shroomgaze/muse-app.git",
    ),
  );
  assert.throws(
    () =>
      assertRepositoryMatches(
        "muse-app",
        { repository: "https://github.com/someone-else/muse-app" },
        "https://github.com/shroomgaze/muse-app.git",
      ),
    /provenance would fail/,
  );
});

test("pack guard rejects secrets and missing required files", () => {
  const pkg = PACKAGES[0];
  const entry = (files) => ({ name: pkg.name, version: "0.22.0", files: files.map((path) => ({ path })) });
  assert.doesNotThrow(() => assertPackContents(pkg, entry(pkg.requiredFiles), "0.22.0"));
  assert.throws(
    () => assertPackContents(pkg, entry([...pkg.requiredFiles, ".env"]), "0.22.0"),
    /forbidden files: \.env/,
  );
  assert.throws(
    () => assertPackContents(pkg, entry([...pkg.requiredFiles, "scripts/publish-npm-dev.mjs"]), "0.22.0"),
    /forbidden files/,
  );
  assert.throws(
    () => assertPackContents(pkg, entry(pkg.requiredFiles.slice(1)), "0.22.0"),
    /missing required files/,
  );
});

test("dev workflow auto-publishes on push to main after tests, OIDC-only, manual dry run kept", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/publish-npm-dev.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /^\s+push:\n\s+branches: \[main\]/m);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /needs: test/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /default: true\n\s+type: boolean/);
  assert.match(workflow, /scripts\/publish-npm-dev\.mjs/);
  assert.doesNotMatch(workflow, /NODE_AUTH_TOKEN|NPM_TOKEN|secrets\./);
  assert.doesNotMatch(workflow, /--tag latest|dist-tag add/);
});
