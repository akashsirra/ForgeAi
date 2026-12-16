const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

function loadUsage(getAdminDb) {
  const source = fs.readFileSync("lib/ai-usage.ts", "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("require", "exports", code)((name) => {
    assert.equal(name, "./firebase-admin");
    return { getAdminDb };
  }, exports);
  return exports;
}

test("quota configuration is bounded", () => {
  const { dailyAiLimit } = loadUsage(() => {});
  for (const value of ["0", "-1", "101", "invalid", "1.5"]) assert.equal(dailyAiLimit(value), 10);
  assert.equal(dailyAiLimit("2"), 2);
  assert.equal(dailyAiLimit("100"), 100);
});

test("quota reserves atomically and rejects after the limit", async () => {
  let used = 0;
  const old = process.env.FORGEAI_DAILY_AI_LIMIT;
  process.env.FORGEAI_DAILY_AI_LIMIT = "2";
  const reference = { collection: () => reference, doc: () => reference };
  const db = { collection: () => reference, runTransaction: async (work) => work({
    get: async () => ({ data: () => ({ used }) }),
    set: (_, value) => { used = value.used; },
  }) };
  try {
    const { reserveAiRequest } = loadUsage(() => db);
    assert.equal(await reserveAiRequest("test-user"), null);
    assert.equal(await reserveAiRequest("test-user"), null);
    const blocked = await reserveAiRequest("test-user");
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("Retry-After")) > 0);
    assert.equal(used, 2);
  } finally {
    if (old === undefined) delete process.env.FORGEAI_DAILY_AI_LIMIT;
    else process.env.FORGEAI_DAILY_AI_LIMIT = old;
  }
});

test("quota service failure rejects AI usage", async () => {
  const { reserveAiRequest } = loadUsage(() => { throw new Error("unavailable"); });
  assert.equal((await reserveAiRequest("test-user")).status, 503);
});
