#!/usr/bin/env node
// Publish all four muse-app packages to the npm `dev` dist-tag.
//
// This script is the guarded half of .github/workflows/publish-npm-dev.yml,
// which runs it automatically on push to main (after its test job) and on
// manual dispatch for dry runs and retries:
// the workflow proves its identity to npm with OIDC trusted publishing, and
// this script refuses to publish anything unless the version is synced in
// all six places, the changelog leads with it, the checkout is the exact
// expected commit on main, every package tarball is clean, and the registry
// state says this version is new (or already fully on `dev`). It never
// touches `latest`; promotion to stable stays a separate maintainer action.
//
// Usage:
//   node scripts/publish-npm-dev.mjs --version X.Y.Z --expected-sha <40-hex>
//   node scripts/publish-npm-dev.mjs --dry-run [--version X.Y.Z]

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, buildExtensionPackages } from "./lib/extension-package.mjs";

export const REGISTRY = "https://registry.npmjs.org/";
export const MIN_NPM_VERSION = "11.5.1"; // first npm CLI with trusted publishing

export const PACKAGES = Object.freeze([
  {
    name: "muse-app",
    builtDir: null, // published from the repository root
    requiredFiles: ["package.json", "README.md", "LICENSE", "CHANGELOG.md", "bin/muse-app.mjs"],
  },
  {
    name: "pi-muse-app",
    builtDir: "pi-muse-app",
    requiredFiles: ["package.json", "README.md", "LICENSE", "DISCLAIMER.md", "extensions/pi/index.mjs"],
  },
  {
    name: "opencode-muse-app",
    builtDir: "opencode-muse-app",
    requiredFiles: ["package.json", "README.md", "LICENSE", "DISCLAIMER.md", "extensions/opencode/index.mjs"],
  },
  {
    name: "mcp-muse-app",
    builtDir: "mcp-muse-app",
    requiredFiles: ["package.json", "README.md", "LICENSE", "DISCLAIMER.md", "extensions/mcp/index.mjs"],
  },
]);

const CLEAN_SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function parseCleanSemver(version, label = "version") {
  const match = CLEAN_SEMVER_RE.exec(String(version ?? ""));
  if (!match) {
    throw new Error(`${label} must be a clean X.Y.Z version, got ${JSON.stringify(version)}`);
  }
  return match.slice(1).map(Number);
}

export function compareSemver(a, b) {
  const left = parseCleanSemver(a);
  const right = parseCleanSemver(b);
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

export function assertNpmVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? "").trim());
  if (!match) throw new Error(`Could not parse npm version ${JSON.stringify(version)}`);
  const parts = match.slice(1).map(Number);
  const minimum = parseCleanSemver(MIN_NPM_VERSION);
  for (let i = 0; i < 3; i++) {
    if (parts[i] === minimum[i]) continue;
    if (parts[i] > minimum[i]) return;
    throw new Error(
      `npm ${version} is too old for trusted publishing; need >= ${MIN_NPM_VERSION}`,
    );
  }
}

function readJson(root, rel) {
  return JSON.parse(readFileSync(path.join(root, ...rel.split("/")), "utf8"));
}

// Trusted publishing generates provenance automatically, and npm checks the
// manifest repository against the repository the workflow runs in. Verify
// all four manifests point at this checkout's origin before publishing any
// of them, so a mismatch cannot stop the release halfway through.
export function normalizeRepositoryUrl(value) {
  let url = typeof value === "string" ? value : value?.url;
  if (!url) return null;
  url = String(url).trim().replace(/^git\+/, "");
  const ssh = /^git@github\.com:(.+)$/.exec(url);
  if (ssh) url = `https://github.com/${ssh[1]}`;
  return url.replace(/\.git$/, "").replace(/\/$/, "").toLowerCase();
}

export function assertRepositoryMatches(name, manifest, expected) {
  const actual = normalizeRepositoryUrl(manifest?.repository);
  const wanted = normalizeRepositoryUrl(expected);
  if (!actual || actual !== wanted) {
    throw new Error(
      `${name}: package.json repository is ${actual ?? "missing"}, expected ${wanted}; ` +
        "trusted-publishing provenance would fail",
    );
  }
}

// The six places docs/RELEASING.md requires to move together, plus the
// changelog entry that must lead the file for the release being published.
export function readReleaseVersions(root = ROOT) {
  const constants = readFileSync(path.join(root, "src", "core", "constants.mjs"), "utf8");
  const constantMatch = /export const VERSION = "([^"]+)";/.exec(constants);
  if (!constantMatch) throw new Error("src/core/constants.mjs does not export a VERSION string");
  const changelog = readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
  const changelogMatch = /^##\s+(\d+\.\d+\.\d+)\b/m.exec(changelog);
  if (!changelogMatch) throw new Error("CHANGELOG.md has no version entry");
  return {
    "package.json": readJson(root, "package.json").version,
    "extensions/pi/package.json": readJson(root, "extensions/pi/package.json").version,
    "extensions/opencode/package.json": readJson(root, "extensions/opencode/package.json").version,
    "extensions/mcp/package.json": readJson(root, "extensions/mcp/package.json").version,
    "extensions/antigravity/plugin.json": readJson(root, "extensions/antigravity/plugin.json").version,
    "src/core/constants.mjs": constantMatch[1],
    "CHANGELOG.md (newest entry)": changelogMatch[1],
  };
}

export function assertVersionSync(versions, expected) {
  parseCleanSemver(expected, "release version");
  const mismatches = Object.entries(versions).filter(([, version]) => version !== expected);
  if (mismatches.length > 0) {
    const detail = mismatches.map(([source, version]) => `${source} is ${version}`).join(", ");
    throw new Error(`Version sync failed for ${expected}: ${detail}`);
  }
}

// Decide what to do with one package from its registry state. Publishing is
// only allowed for a version that does not exist yet and is newer than both
// channels; an existing version is never retagged automatically, and a
// version already on `dev` is skipped so a partial publish can resume.
export function decidePackageAction({ name, version, distTags = {}, versions = [] }) {
  parseCleanSemver(version, "release version");
  const existing = new Set(Array.isArray(versions) ? versions : Object.keys(versions));
  if (distTags.dev === version) {
    if (!existing.has(version)) {
      throw new Error(`${name}: dev tag points at ${version} but the registry has no such version`);
    }
    return { action: "skip", reason: `already on dev at ${version}` };
  }
  if (existing.has(version)) {
    throw new Error(
      `${name}@${version} already exists on npm but dev is ${distTags.dev ?? "unset"}; ` +
        "refusing to retag an existing version automatically",
    );
  }
  if (distTags.latest && compareSemver(version, distTags.latest) <= 0) {
    throw new Error(`${name}: ${version} is not newer than latest (${distTags.latest})`);
  }
  if (distTags.dev && compareSemver(version, distTags.dev) <= 0) {
    throw new Error(`${name}: ${version} is not newer than dev (${distTags.dev})`);
  }
  return { action: "publish", reason: `new version, dev is ${distTags.dev ?? "unset"}` };
}

const FORBIDDEN_PREFIXES = [".github/", ".tools/", "node_modules/", ".packages/", "test/", "scripts/"];
const FORBIDDEN_SUFFIXES = [".tgz", ".db", ".db-wal", ".db-shm", ".sqlite", ".sqlite3", ".bak", ".backup"];

function isForbiddenPackPath(file) {
  if (FORBIDDEN_PREFIXES.some((prefix) => file.startsWith(prefix))) return true;
  if (FORBIDDEN_SUFFIXES.some((suffix) => file.endsWith(suffix))) return true;
  const base = file.split("/").pop();
  if (base === ".env" || (base.startsWith(".env.") && base !== ".env.example")) return true;
  if (/cookie[^/]*\.txt$/i.test(base)) return true;
  return false;
}

export function assertPackContents(pkg, entry, version) {
  if (!entry || entry.name !== pkg.name || entry.version !== version) {
    throw new Error(
      `npm pack dry-run for ${pkg.name} reported ${entry?.name}@${entry?.version}, expected ${pkg.name}@${version}`,
    );
  }
  const files = (entry.files ?? []).map((file) => (typeof file === "string" ? file : file.path));
  const forbidden = files.filter(isForbiddenPackPath);
  if (forbidden.length > 0) {
    throw new Error(`${pkg.name} tarball would contain forbidden files: ${forbidden.join(", ")}`);
  }
  const missing = pkg.requiredFiles.filter((file) => !files.includes(file));
  if (missing.length > 0) {
    throw new Error(`${pkg.name} tarball is missing required files: ${missing.join(", ")}`);
  }
  return files;
}

export function parseArgs(argv) {
  const args = { version: null, expectedSha: null, dryRun: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--version") {
      const value = argv[++i];
      if (!value) throw new Error("--version requires a value");
      args.version = value;
    } else if (arg === "--expected-sha") {
      const value = argv[++i];
      if (!value) throw new Error("--expected-sha requires a value");
      args.expectedSha = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (args.version) parseCleanSemver(args.version, "--version");
  if (args.expectedSha && !/^[0-9a-f]{40}$/.test(args.expectedSha)) {
    throw new Error("--expected-sha must be a full 40-character commit SHA");
  }
  return args;
}

function runCapture(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status}): ${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  return result.stdout;
}

function gitValue(args) {
  return runCapture("git", ["-C", ROOT, ...args]).trim();
}

function assertCheckout({ expectedSha, dryRun }) {
  const head = gitValue(["rev-parse", "HEAD"]);
  if (expectedSha && head !== expectedSha) {
    throw new Error(`HEAD is ${head}, expected ${expectedSha}; refusing to publish a different commit`);
  }
  if (process.env.GITHUB_SHA && head !== process.env.GITHUB_SHA) {
    throw new Error(`HEAD is ${head} but GITHUB_SHA is ${process.env.GITHUB_SHA}`);
  }
  if (process.env.GITHUB_ACTIONS === "true") {
    if (!expectedSha) throw new Error("--expected-sha is required when publishing from GitHub Actions");
    if (process.env.GITHUB_REF !== "refs/heads/main") {
      throw new Error(`Refusing to publish from ${process.env.GITHUB_REF}; dev publishes run from main only`);
    }
  }
  const dirty = gitValue(["status", "--porcelain"]);
  if (dirty) {
    const message = `Working tree is not clean:\n${dirty}`;
    if (!dryRun) throw new Error(message);
    console.warn(`warning (dry-run only): ${message}`);
  }
  return head;
}

export async function fetchPackument(name, fetchImpl = fetch) {
  const response = await fetchImpl(`${REGISTRY}${encodeURIComponent(name)}`, {
    headers: {
      accept: "application/vnd.npm.install-v1+json",
      "cache-control": "no-cache",
    },
  });
  if (response.status === 404) throw new Error(`${name} does not exist on npm yet`);
  if (!response.ok) throw new Error(`Registry lookup for ${name} failed: HTTP ${response.status}`);
  const data = await response.json();
  return {
    distTags: data["dist-tags"] ?? {},
    versions: Object.keys(data.versions ?? {}),
  };
}

function packDryRun(pkg, dir, version) {
  const stdout = runCapture("npm", ["pack", "--dry-run", "--json"], { cwd: dir });
  const parsed = JSON.parse(stdout);
  const entries = Array.isArray(parsed) ? parsed : Object.values(parsed);
  const entry = entries.find((candidate) => candidate?.name === pkg.name) ?? entries[0];
  return assertPackContents(pkg, entry, version);
}

function publishPackage(pkg, dir) {
  // Trusted publishing only: strip any token-shaped environment so a stray
  // secret can never silently turn this into a token publish.
  const env = { ...process.env };
  delete env.NODE_AUTH_TOKEN;
  delete env.NPM_TOKEN;
  const result = spawnSync(
    "npm",
    ["publish", "--tag", "dev", "--access", "public", "--registry", REGISTRY],
    { cwd: dir, env, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `npm publish failed for ${pkg.name} (${result.status}). Stopping before the remaining ` +
        "packages. Do not promote anything to latest; record which dev tags moved, fix the " +
        "cause, then either finish this version on dev for all four packages or burn it " +
        "and start the next version (see docs/RELEASING.md).",
    );
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForDevTags(version, { timeoutMs = 600_000, intervalMs = 15_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const states = [];
    for (const pkg of PACKAGES) {
      const { distTags } = await fetchPackument(pkg.name);
      states.push({ name: pkg.name, dev: distTags.dev ?? null, latest: distTags.latest ?? null });
    }
    if (states.every((state) => state.dev === version)) return states;
    if (Date.now() >= deadline) {
      const detail = states.map((state) => `${state.name} dev=${state.dev}`).join(", ");
      throw new Error(`Timed out waiting for dev tags to reach ${version}: ${detail}`);
    }
    console.log(`waiting for registry propagation to dev=${version}...`);
    await sleep(intervalMs);
  }
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(
      "Usage: node scripts/publish-npm-dev.mjs --version X.Y.Z --expected-sha <40-hex> [--dry-run]",
    );
    return;
  }

  const versions = readReleaseVersions();
  const version = args.version ?? versions["package.json"];
  assertVersionSync(versions, version);
  const head = assertCheckout(args);

  const npmVersion = runCapture("npm", ["--version"]).trim();
  try {
    assertNpmVersion(npmVersion);
  } catch (error) {
    if (!args.dryRun) throw error;
    console.warn(`warning (dry-run only): ${error.message}`);
  }
  console.log(`publishing muse-app ${version} to npm dev from ${head} (npm ${npmVersion})`);

  // Registry preflight for all four packages before anything is built or
  // published, so a refusal never leaves a half-published release behind.
  const plan = [];
  for (const pkg of PACKAGES) {
    const { distTags, versions: existing } = await fetchPackument(pkg.name);
    const decision = decidePackageAction({ name: pkg.name, version, distTags, versions: existing });
    plan.push({ pkg, distTags, ...decision });
    console.log(`${pkg.name}: ${decision.action} (${decision.reason}); latest=${distTags.latest ?? "unset"}`);
  }

  const built = buildExtensionPackages({ baseRoot: ROOT, clean: true });
  const builtByName = new Map(built.map((pkg) => [pkg.name, pkg]));
  const origin = gitValue(["remote", "get-url", "origin"]);
  for (const step of plan) {
    step.dir = step.pkg.builtDir ? builtByName.get(step.pkg.name)?.outDir : ROOT;
    if (!step.dir) throw new Error(`Extension build did not produce ${step.pkg.name}`);
    const manifest = readJson(step.dir, "package.json");
    if (manifest.name !== step.pkg.name || manifest.version !== version) {
      throw new Error(`Built ${step.pkg.name} manifest is ${manifest.name}@${manifest.version}, expected ${version}`);
    }
    assertRepositoryMatches(step.pkg.name, manifest, origin);
    const files = packDryRun(step.pkg, step.dir, version);
    console.log(`${step.pkg.name}: tarball check passed (${files.length} files)`);
  }

  if (args.dryRun) {
    console.log("dry-run: no packages published, no dist-tags moved");
    return;
  }

  for (const step of plan) {
    if (step.action === "skip") continue;
    console.log(`publishing ${step.pkg.name}@${version} to dev...`);
    publishPackage(step.pkg, step.dir);
  }

  const states = await waitForDevTags(version);
  for (const state of states) {
    const before = plan.find((step) => step.pkg.name === state.name).distTags.latest ?? null;
    if (state.latest !== before) {
      throw new Error(
        `${state.name}: latest moved from ${before} to ${state.latest} during the dev publish; investigate before promoting`,
      );
    }
    console.log(`${state.name}: dev=${state.dev}, latest=${state.latest} (unchanged)`);
  }
  console.log(`dev publish complete: all four packages at ${version} on dev; latest untouched`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(error?.message ?? String(error));
    process.exitCode = 1;
  });
}
