const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync("lib/deployment-url.ts", "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const validator = {};
new Function("exports", outputText)(validator);
const { verifiedDeploymentUrl } = validator;

test("preserves Vercel deployment roots returned by ForgeAI", () => {
  assert.equal(verifiedDeploymentUrl("https://forge-demo-123.vercel.app"), "https://forge-demo-123.vercel.app/");
  assert.equal(verifiedDeploymentUrl("https://demo.vercel.app/"), "https://demo.vercel.app/");
});

test("omits absent and malformed deployment records", () => {
  for (const value of [undefined, null, false, 123, {}, "", "not a URL", "https://demo.vercel.app\n"]) {
    assert.equal(verifiedDeploymentUrl(value), null);
  }
});

test("only accepts HTTPS Vercel project roots", () => {
  for (const value of [
    "http://demo.vercel.app",
    "https://example.org",
    "https://vercel.app",
    "https://demo.vercel.app/guides",
    "https://demo.vercel.app:8443",
    "https://demo.vercel.app?view=1",
    "https://demo.vercel.app#intro",
  ]) {
    assert.equal(verifiedDeploymentUrl(value), null, value);
  }
});
