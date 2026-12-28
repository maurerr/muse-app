// Phase 1 of docs/ROADMAP.md: shared offline contract fixtures.
// The JSON cases under fixtures/contract/ are the contract every frontend
// (gateway today, Pi/OpenCode extensions next) must satisfy identically.
// Add cases there, not here; this runner only interprets the fixture format.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseReply, protocolSignal } from "../src/core/reply.mjs";
import { serializeMessages, toolDefinitionsForPrompt } from "../src/core/prompt.mjs";
import { buildPrompt, formatToolDefinitions, protocolHeader } from "../src/core/protocol.mjs";

function loadFixture(name) {
  return JSON.parse(readFileSync(new URL(`../fixtures/contract/${name}`, import.meta.url), "utf8"));
}

const replyFixture = loadFixture("reply-cases.json");
for (const c of replyFixture.cases) {
  test(`contract/reply: ${c.name}`, () => {
    const tools = (c.tools ?? []).map((name) => {
      const tool = replyFixture.tools[name];
      assert.ok(tool, `fixture references unknown tool ${name}`);
      return tool;
    });
    const parsed = parseReply(c.input, { tools, ...(c.options ?? {}) });
    assert.equal(parsed.kind, c.expect.kind);
    if (c.expect.kind === "final") assert.equal(parsed.text, c.expect.text);
    if (c.expect.kind === "tools") assert.deepEqual(parsed.calls, c.expect.calls);
    if (c.expect.kind === "invalid") {
      for (const needle of c.expect.errorsContain ?? []) {
        assert.ok(
          parsed.errors.some((e) => e.includes(needle)),
          `expected an error containing ${JSON.stringify(needle)}, got ${JSON.stringify(parsed.errors)}`,
        );
      }
    }
    if ("signal" in c) assert.equal(protocolSignal(c.input), c.signal ?? undefined);
  });
}

const promptFixture = loadFixture("prompt-cases.json");
for (const c of promptFixture.cases) {
  test(`contract/prompt: ${c.name}`, () => {
    const { transcript, attachments } = serializeMessages(c.messages, c.options ?? {});
    assert.equal(transcript, c.expect.transcript);
    assert.equal(attachments.length, c.expect.attachments.length);
    c.expect.attachments.forEach((expected, i) => {
      for (const [key, value] of Object.entries(expected)) {
        assert.equal(attachments[i][key], value, `attachments[${i}].${key}`);
      }
    });
  });
}

const overflowFixture = loadFixture("overflow-cases.json");
for (const c of overflowFixture.cases) {
  test(`contract/overflow: ${c.name}`, () => {
    const out = buildPrompt({
      tools: [],
      toolChoice: "auto",
      messages: c.messages,
      ...(c.options ?? {}),
    });
    assert.equal(Boolean(out.overflowed), c.expect.overflowed);
    assert.deepEqual(out.attachments.map((attachment) => attachment.filename), c.expect.attachmentNames);
    for (const needle of c.expect.promptIncludes ?? []) {
      assert.ok(out.prompt.includes(needle), `prompt must include ${JSON.stringify(needle)}`);
    }
    for (const needle of c.expect.promptExcludes ?? []) {
      assert.ok(!out.prompt.includes(needle), `prompt must not include ${JSON.stringify(needle)}`);
    }
    const byName = new Map(out.attachments.map((attachment) => [
      attachment.filename,
      Buffer.from(attachment.data_base64, "base64").toString("utf8"),
    ]));
    for (const [filename, needles] of Object.entries(c.expect.attachmentIncludes ?? {})) {
      const text = byName.get(filename);
      assert.ok(text !== undefined, `missing attachment ${filename}`);
      for (const needle of needles) {
        assert.ok(text.includes(needle), `${filename} must include ${JSON.stringify(needle)}`);
      }
    }
  });
}

const toolHeaderFixture = loadFixture("tool-header-cases.json");
for (const c of toolHeaderFixture.cases) {
  test(`contract/tool-header: ${c.name}`, () => {
    const header = protocolHeader({
      tools: c.tools,
      toolChoice: c.toolChoice ?? "auto",
      responseFormat: undefined,
      parallel: c.parallel ?? true,
    });
    for (const needle of c.expect.headerIncludes ?? []) {
      assert.ok(header.includes(needle), `header must include ${JSON.stringify(needle)}\n${header}`);
    }
    for (const needle of c.expect.headerExcludes ?? []) {
      assert.ok(!header.includes(needle), `header must not include ${JSON.stringify(needle)}\n${header}`);
    }
    if (c.expect.compactRatioMax !== undefined) {
      const json = JSON.stringify(toolDefinitionsForPrompt(c.tools));
      const compact = formatToolDefinitions(c.tools);
      assert.ok(compact.length < json.length * c.expect.compactRatioMax,
        `compact tool definitions (${compact.length} chars) should be at most ${c.expect.compactRatioMax}x JSON (${json.length} chars)`);
    }
  });
}
