const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

function loadUsage(getAdminDb, DateClass = Date) {
  const source = fs.readFileSync("lib/ai-usage.ts", "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("require", "exports", "Date", code)((name) => {
    assert.equal(name, "./firebase-admin");
    return { getAdminDb };
  }, exports, DateClass);
  return exports;
}

test("quota configuration is bounded", () => {
  const { dailyAiLimit } = loadUsage(() => {});
  for (const value of ["0", "-1", "101", "invalid", "1.5"]) assert.equal(dailyAiLimit(value), 10);
  assert.equal(dailyAiLimit("2"), 2);
  assert.equal(dailyAiLimit("100"), 100);
});

test("quota reserves atomically and rejects after the limit", async () => {
  const counters = new Map();
  const old = process.env.FORGEAI_DAILY_AI_LIMIT;
  const oldGlobal = process.env.FORGEAI_GLOBAL_DAILY_AI_LIMIT;
  process.env.FORGEAI_DAILY_AI_LIMIT = "2";
  process.env.FORGEAI_GLOBAL_DAILY_AI_LIMIT = "3";
  const ref = (path) => ({ path, collection: (id) => ref(path + "/" + id), doc: (id) => ref(path + "/" + id) });
  const db = { collection: (id) => ref(id), runTransaction: async (work) => work({
    get: async (r) => ({ data: () => ({ used: counters.get(r.path) ?? 0 }) }),
    set: (r, value) => { counters.set(r.path, value.used); },
  }) };
  try {
    const { reserveAiRequest } = loadUsage(() => db);
    assert.equal(await reserveAiRequest("test-user"), null);
    assert.equal(await reserveAiRequest("test-user"), null);
    const blocked = await reserveAiRequest("test-user");
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("Retry-After")) > 0);
    assert.equal(await reserveAiRequest("another-user"), null);
    assert.equal((await reserveAiRequest("third-user")).status, 429);
    assert.equal([...counters.entries()].find(([key]) => key.startsWith("aiGlobalUsage/"))[1], 3);
  } finally {
    if (old === undefined) delete process.env.FORGEAI_DAILY_AI_LIMIT;
    else process.env.FORGEAI_DAILY_AI_LIMIT = old;
    if (oldGlobal === undefined) delete process.env.FORGEAI_GLOBAL_DAILY_AI_LIMIT;
    else process.env.FORGEAI_GLOBAL_DAILY_AI_LIMIT = oldGlobal;
  }
});

test("quota service failure rejects AI usage", async () => {
  const { reserveAiRequest } = loadUsage(() => { throw new Error("unavailable"); });
  assert.equal((await reserveAiRequest("test-user")).status, 503);
});

test("both counters reset at UTC midnight and Retry-After matches the rollover", async () => {
  let now = Date.parse("2026-01-01T23:59:58Z");
  class FixedDate extends Date {
    constructor() { super(now); }
    static now() { return now; }
  }
  const counters = new Map();
  const ref = (path) => ({
    path,
    collection: (id) => ref(path + "/" + id),
    doc: (id) => ref(path + "/" + id),
  });
  const db = {
    collection: ref,
    runTransaction: async (work) => work({
      get: async ({ path }) => ({ data: () => counters.get(path) }),
      set: ({ path }, value) => counters.set(path, value),
    }),
  };
  const old = process.env.FORGEAI_DAILY_AI_LIMIT;
  const oldGlobal = process.env.FORGEAI_GLOBAL_DAILY_AI_LIMIT;
  process.env.FORGEAI_DAILY_AI_LIMIT = "1";
  process.env.FORGEAI_GLOBAL_DAILY_AI_LIMIT = "1";
  try {
    const { reserveAiRequest } = loadUsage(() => db, FixedDate);
    assert.equal(await reserveAiRequest("test-user"), null);
    const blocked = await reserveAiRequest("test-user");
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("Retry-After"), "2");

    now = Date.parse("2026-01-02T00:00:00Z");
    assert.equal(await reserveAiRequest("test-user"), null);
    for (const day of ["2026-01-01", "2026-01-02"]) {
      const expected = { day, used: 1 };
      assert.deepEqual(counters.get(`aiUsage/test-user/days/${day}`), expected);
      assert.deepEqual(counters.get(`aiGlobalUsage/${day}`), expected);
    }
    assert.equal(counters.size, 4);
  } finally {
    if (old === undefined) delete process.env.FORGEAI_DAILY_AI_LIMIT;
    else process.env.FORGEAI_DAILY_AI_LIMIT = old;
    if (oldGlobal === undefined) delete process.env.FORGEAI_GLOBAL_DAILY_AI_LIMIT;
    else process.env.FORGEAI_GLOBAL_DAILY_AI_LIMIT = oldGlobal;
  }
});
