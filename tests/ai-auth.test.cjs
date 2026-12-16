const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

function loadAuth(getAdminAuth) {
  const source = fs.readFileSync("lib/ai-auth.ts", "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("require", "exports", code)((name) => {
    assert.equal(name, "./firebase-admin");
    return { getAdminAuth };
  }, exports);
  return exports.requireAiUser;
}
const request = (token) => new Request("https://example.test/api/generate", {
  method: "POST",
  headers: token ? { Authorization: token } : {},
});

test("missing and malformed tokens never initialize Firebase", async () => {
  let calls = 0;
  const guard = loadAuth(() => { calls++; throw new Error("unexpected"); });
  for (const token of [undefined, "Basic abc", "Bearer "]) {
    assert.equal((await guard(request(token))).status, 401);
  }
  assert.equal(calls, 0);
});
test("valid token is verified by Firebase", async () => {
  const guard = loadAuth(() => ({ verifyIdToken: async (token) => {
    assert.equal(token, "verified-token");
    return { uid: "user-1" };
  }}));
  assert.deepEqual(await guard(request("Bearer verified-token")), { uid: "user-1" });
});
test("invalid token is rejected", async () => {
  const guard = loadAuth(() => ({ verifyIdToken: async () => { throw new Error("invalid"); } }));
  assert.equal((await guard(request("Bearer invalid"))).status, 401);
});
test("missing server configuration fails closed", async () => {
  const guard = loadAuth(() => { throw new Error("configuration"); });
  assert.equal((await guard(request("Bearer token"))).status, 503);
});
