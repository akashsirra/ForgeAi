const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const code = ts.transpileModule(fs.readFileSync("lib/billing.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const billing = {};
new Function("require", "exports", code)((name) => {
  assert.equal(name, "./firebase-admin");
  return { getAdminDb: () => { throw new Error("unexpected database call"); } };
}, billing);

test("only verified live unexpired subscriptions grant Pro", () => {
  const original = process.env.STRIPE_PRICE_ID;
  process.env.STRIPE_PRICE_ID = "price_expected";
  const valid = { plan: "pro", subscriptionStatus: "active", verifiedStripePriceId: "price_expected",
    verifiedStripeLiveMode: true, currentPeriodEnd: Math.floor(Date.now()/1000) + 3600 };
  try {
    assert.equal(billing.hasVerifiedPro(valid), true);
    assert.equal(billing.hasVerifiedPro({...valid, subscriptionStatus:"trialing"}), true);
    for (const changes of [{subscriptionStatus:"past_due"}, {subscriptionStatus:"canceled"},
      {verifiedStripeLiveMode:false}, {verifiedStripePriceId:"price_wrong"}, {currentPeriodEnd:0},
      {plan:"free"}, {verifiedStripePriceId:undefined}]) {
      assert.equal(billing.hasVerifiedPro({...valid, ...changes}), false);
    }
    assert.equal(billing.hasVerifiedPro(), false);
  } finally {
    if (original === undefined) delete process.env.STRIPE_PRICE_ID;
    else process.env.STRIPE_PRICE_ID = original;
  }
});
test("billing redirects ignore request origin and require configured HTTPS", () => {
  const old = process.env.NEXT_PUBLIC_APP_URL;
  const req = new Request("https://forge.example", {headers:{origin:"https://untrusted.example"}});
  try {
    delete process.env.NEXT_PUBLIC_APP_URL;
    assert.throws(() => billing.getAppUrl(req));
    for (const value of ["http://forge.example", "https://forge.example/path", "https://forge.example/?x=1"]) {
      process.env.NEXT_PUBLIC_APP_URL = value;
      assert.throws(() => billing.getAppUrl(req));
    }
    process.env.NEXT_PUBLIC_APP_URL = "https://forge.example/";
    assert.equal(billing.getAppUrl(req), "https://forge.example");
  } finally {
    if (old === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = old;
  }
});
