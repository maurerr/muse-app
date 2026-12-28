import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccountPool, classifyAccountFailure } from "../src/accounts.mjs";
import { MuseAuthError, MuseReplyError } from "../src/core/errors.mjs";
import { MuseHttpError } from "../src/core/auth.mjs";
import { MuseGatewayError } from "../src/core/link.mjs";
import { startGateway } from "../src/gateway.mjs";
import { openDb } from "../src/db.mjs";

const okGateway = (cookie) => ({ cookie, closed: false, close() { this.closed = true; } });

test("classifyAccountFailure separates auth, quota, transient and local errors", () => {
  assert.equal(classifyAccountFailure(new MuseAuthError("Muse refused the login (HTTP 401)")), "auth");
  assert.equal(classifyAccountFailure(new MuseHttpError(403, "Muse /chat failed")), "auth");
  assert.equal(classifyAccountFailure(new Error("login expired")), "auth");
  assert.equal(classifyAccountFailure(new MuseGatewayError("This Muse account has no VM yet.", "auth")), "auth");
  assert.equal(classifyAccountFailure(new MuseHttpError(429, "Muse /chat failed: HTTP 429")), "quota");
  assert.equal(classifyAccountFailure(new Error("weekly quota exhausted")), "quota");
  assert.equal(classifyAccountFailure(new MuseGatewayError("Muse timed out", "timeout")), "transient");
  assert.equal(classifyAccountFailure(new Error("socket hang up ECONNRESET")), "transient");
  assert.equal(classifyAccountFailure(new MuseHttpError(503, "Muse unavailable")), "transient");
  assert.equal(classifyAccountFailure(new Error("unexpected parser state")), "unknown");
  assert.equal(classifyAccountFailure(new MuseReplyError("bad reply")), null, "reply repair failures are not account failures");
  assert.equal(classifyAccountFailure(Object.assign(new Error("aborted"), { name: "AbortError" })), null, "client aborts are not account failures");
});

test("AccountPool auth failures block until revalidated instead of retrying hot", async () => {
  let now = 1_000;
  let badCalls = 0;
  const good = okGateway("hatch_sess=good");
  const logs = [];
  const pool = new AccountPool({
    accounts: [
      { id: "bad", label: "Bad", cookie: "hatch_sess=bad" },
      { id: "good", label: "Good", cookie: "hatch_sess=good" },
    ],
    now: () => now,
    log: (event, payload) => logs.push({ event, payload }),
    connect: async ({ cookie }) => {
      if (cookie === "hatch_sess=bad") {
        badCalls++;
        if (badCalls === 1) throw new MuseAuthError("Muse refused the login (HTTP 401). Sign in again.");
        return okGateway(cookie);
      }
      return good;
    },
  });
  assert.equal(await pool.getGateway(), good);
  const bad = pool.describe().find((a) => a.id === "bad");
  assert.equal(bad.error, "Muse refused the login (HTTP 401). Sign in again.");
  assert.equal(bad.coolingDown, true);
  assert.equal(bad.needsRevalidate, true);
  assert.equal(bad.cooldownKind, "auth");
  assert.equal(badCalls, 1);
  assert.equal(JSON.stringify(pool.describe()).includes("hatch_sess"), false);
  assert.equal(JSON.stringify(logs).includes("hatch_sess"), false);

  now += 7 * 24 * 60 * 60 * 1000;
  assert.equal(await pool.getGateway(), good, "auth-invalid account stays blocked even after a long wait");
  assert.equal(badCalls, 1, "the pool must not connect the rejected account again");

  pool.markHealthy("bad");
  assert.equal(pool.describe().find((a) => a.id === "bad").needsRevalidate, false);
  assert.equal((await pool.getGateway()).cookie, "hatch_sess=bad");
  assert.equal(badCalls, 2);
});

test("AccountPool quota failures cool down until resetsAt or the quota fallback", async () => {
  let now = 10_000;
  const resetAt = now + 60_000;
  let calls = 0;
  const pool = new AccountPool({
    accounts: [{
      id: "one", label: "One", cookie: "hatch_sess=one",
      quota: { remainingPercent: 0, resetsAt: new Date(resetAt).toISOString() },
    }],
    now: () => now,
    connect: async ({ cookie }) => {
      calls++;
      if (calls === 1) throw new MuseHttpError(429, "Muse /chat failed: HTTP 429 (weekly quota exhausted)");
      return okGateway(cookie);
    },
  });
  await assert.rejects(() => pool.getGateway(), /quota/);
  const state = pool.describe()[0];
  assert.equal(state.coolingDown, true);
  assert.equal(state.cooldownKind, "quota");
  assert.equal(pool.states[0].cooldownUntil, resetAt);

  now = resetAt - 1;
  await assert.rejects(() => pool.getGateway(), /cooling down/);
  assert.equal(calls, 1, "quota-exhausted account is not retried before reset");

  now = resetAt;
  assert.equal((await pool.getGateway()).cookie, "hatch_sess=one");
  assert.equal(calls, 2, "account becomes usable at reset");

  // Without a resetsAt timestamp the default fallback is one hour.
  const fallback = new AccountPool({
    accounts: [{ id: "two", cookie: "hatch_sess=two" }],
    now: () => now,
    connect: async () => { throw new MuseHttpError(402, "Muse /chat failed: HTTP 402 (out of credits)"); },
  });
  await assert.rejects(() => fallback.getGateway(), /out of credits/);
  assert.equal(fallback.states[0].cooldownUntil, now + 60 * 60 * 1000);
});

test("AccountPool transient failures retry immediately and unknown failures use the short cooldown", async () => {
  let now = 20_000;
  let calls = 0;
  const pool = new AccountPool({
    accounts: [{ id: "one", cookie: "hatch_sess=one" }],
    now: () => now,
    connect: async ({ cookie }) => {
      calls++;
      if (calls === 1) throw new MuseGatewayError("Muse timed out", "timeout");
      return okGateway(cookie);
    },
  });
  await assert.rejects(() => pool.getGateway(), /timed out/);
  assert.equal(pool.describe()[0].coolingDown, false, "timeout gets no cooldown");
  assert.equal((await pool.getGateway()).cookie, "hatch_sess=one");
  assert.equal(calls, 2, "transient failure is retried right away");

  let unknownCalls = 0;
  const unknownPool = new AccountPool({
    accounts: [{ id: "x", cookie: "hatch_sess=x" }],
    now: () => now,
    cooldownMs: 5_000,
    connect: async ({ cookie }) => {
      unknownCalls++;
      if (unknownCalls === 1) throw new Error("unexpected parser state");
      return okGateway(cookie);
    },
  });
  await assert.rejects(() => unknownPool.getGateway(), /unexpected parser state/);
  assert.equal(unknownPool.describe()[0].coolingDown, true);
  assert.equal(unknownPool.states[0].cooldownUntil, now + 5_000);
  await assert.rejects(() => unknownPool.getGateway(), /cooling down/);
  now += 5_000;
  assert.equal((await unknownPool.getGateway()).cookie, "hatch_sess=x");
});

test("AccountPool reportFailure cools down runtime turn failures and markHealthy clears them", async () => {
  let now = 30_000;
  const gateways = {
    "hatch_sess=a": okGateway("hatch_sess=a"),
    "hatch_sess=b": okGateway("hatch_sess=b"),
  };
  const pool = new AccountPool({
    accounts: [
      { id: "a", label: "A", cookie: "hatch_sess=a" },
      { id: "b", label: "B", cookie: "hatch_sess=b" },
    ],
    now: () => now,
    connect: async ({ cookie }) => {
      if (gateways[cookie].closed) gateways[cookie] = okGateway(cookie);
      return gateways[cookie];
    },
  });
  assert.equal((await pool.getGateway()).cookie, "hatch_sess=a");
  assert.equal(pool.reportFailure("a", new MuseAuthError("Muse rejected the access token.")), "auth");
  assert.equal(gateways["hatch_sess=a"].closed, true, "auth-invalid gateway connection is closed");
  const a = pool.describe().find((x) => x.id === "a");
  assert.equal(a.needsRevalidate, true);
  assert.equal(a.coolingDown, true);
  now += 1;
  assert.equal((await pool.getGateway()).cookie, "hatch_sess=b", "healthy account takes over");

  assert.equal(pool.reportFailure("b", new Error("reply parser invalid")), "unknown");
  assert.equal(pool.reportFailure("b", new MuseReplyError("bad reply")), null, "local reply errors leave account healthy");
  pool.markHealthy("a");
  now += 1;
  assert.equal((await pool.getGateway()).cookie, "hatch_sess=a", "revalidated account is selectable again");
  assert.equal(pool.reportFailure("missing", new Error("x")), null);
});

test("Gateway reports runtime account failures back to the pool and fails over", async () => {
  const makeGateway = (cookie, fail = false) => ({
    cookie, closed: false, seq: 0, sent: [], replied: false,
    async sendChat({ text, sessionId }) {
      this.sent.push({ text, sessionId });
      if (fail) throw new MuseAuthError("Muse rejected the access token.");
      this.replied = true;
      this.seq += 2;
      const reply = '{"type":"final","text":"ok"}';
      this.history = async () => [{ seq: this.seq, event_name: "message.assistant", payload: { display_text: reply, content: reply, status: "completed", message_id: "a", metadata: { message_kind: "message" } } }];
      return { messageId: "u", sessionId };
    },
    close() { this.closed = true; },
  });
  const gateways = {
    "hatch_sess=a": makeGateway("hatch_sess=a", true),
    "hatch_sess=b": makeGateway("hatch_sess=b"),
  };
  const pool = new AccountPool({
    accounts: [
      { id: "a", label: "A", cookie: "hatch_sess=a" },
      { id: "b", label: "B", cookie: "hatch_sess=b" },
    ],
    connect: async ({ cookie }) => gateways[cookie],
  });
  const info = await startGateway({
    port: 0, host: "127.0.0.1", apiKey: "", db: openDb(mkdtempSync(join(tmpdir(), "muse-cooldown-"))),
    accounts: pool, threadCache: null, coreOptions: { statusDelayMs: 0 },
  });
  try {
    const post = () => fetch(`${info.url}/v1/chat/completions`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "muse-spark-1.3", messages: [{ role: "user", content: "hi" }] }),
    });
    const first = await post();
    assert.equal(first.status, 401);
    assert.equal(gateways["hatch_sess=a"].closed, true);
    const a = pool.describe().find((x) => x.id === "a");
    assert.equal(a.needsRevalidate, true);
    assert.equal(a.coolingDown, true);
    const second = await post();
    assert.equal(second.status, 200);
    assert.equal((await second.json()).choices[0].message.content, "ok");
    assert.equal(gateways["hatch_sess=b"].sent.length, 1, "healthy account serves the retried request");
    assert.equal((await fetch(`${info.url}/admin/accounts`)).status, 401, "admin auth still required without admin key");
  } finally {
    pool.close();
    await new Promise((resolve) => info.server.close(resolve));
  }
});
