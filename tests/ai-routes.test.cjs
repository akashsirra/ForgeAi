const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

function load(path, modules = {}) {
  const source = fs.readFileSync(path, "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("require", "exports", code)((name) => {
    if (!Object.hasOwn(modules, name)) throw new Error("Unexpected dependency: " + name);
    return modules[name];
  }, exports);
  return exports;
}

const quality = load("lib/site-quality.ts");
const html = '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><style>h1{font-size:clamp(1rem,4vw,3rem)}' +
  '/*' + 'x'.repeat(1400) + '*/</style></head><body><h1>Demo website</h1></body></html>';
const env = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, GROQ_API_KEY: process.env.GROQ_API_KEY };
before(() => { delete process.env.OPENAI_API_KEY; process.env.GROQ_API_KEY = "fake-local-test-key"; });
after(() => { for (const [key,value] of Object.entries(env)) {
  if (value === undefined) delete process.env[key]; else process.env[key] = value;
} });
function route(kind, options = {}) {
  const calls = { auth: 0, quota: 0, provider: 0 };
  const { POST } = load("app/api/" + kind + "/route.ts", {
    "../../../lib/ai-auth": { requireAiUser: async () => {
      calls.auth++;
      return options.denied ? Response.json({error:"Unauthorized"},{status:401}) : {uid:"test-user"};
    } },
    "../../../lib/ai-usage": { reserveAiRequest: async (uid) => {
      assert.equal(uid,"test-user"); calls.quota++;
      return options.limited ? Response.json({error:"Limited"},{status:429}) : null;
    } },
    "@ai-sdk/groq": { groq: (model) => model },
    ai: { generateText: async (args) => {
      calls.provider++;
      assert.equal(args.maxRetries,0);
      assert.ok(args.maxOutputTokens <= 12000);
      return {text: options.invalid ? "invalid HTML" : html.replace("Demo website",kind === "edit" ? "Edited demo" : "Demo website")};
    } },
    "../../../lib/site-quality": quality,
  });
  const run = (body) => POST(new Request("https://example.test/api/" + kind,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
  }));
  return {calls, run};
}

test("authenticated generation and editing return complete HTML using mocked providers", async () => {
  const generation = route("generate");
  const generated = await generation.run({prompt:"Create a demo website"});
  assert.equal(generated.status,200);
  const result = await generated.json();
  assert.ok(quality.validateHtml(result.html).valid);
  assert.deepEqual(generation.calls,{auth:1,quota:1,provider:1});
  const editor = route("edit");
  const edited = await editor.run({html:result.html,instruction:"Change the heading"});
  assert.equal(edited.status,200);
  assert.ok((await edited.json()).html.includes("Edited demo"));
  assert.deepEqual(editor.calls,{auth:1,quota:1,provider:1});
});
test("authentication or quota rejection never contacts providers", async () => {
  for(const kind of ["generate","edit"]) {
    const body = kind === "generate" ? {prompt:"Demo"} : {html,instruction:"Edit"};
    const denied = route(kind,{denied:true});
    assert.equal((await denied.run(body)).status,401);
    assert.deepEqual(denied.calls,{auth:1,quota:0,provider:0});
    const limited = route(kind,{limited:true});
    assert.equal((await limited.run(body)).status,429);
    assert.deepEqual(limited.calls,{auth:1,quota:1,provider:0});
  }
});
test("invalid provider output cannot trigger more than three calls per request", async () => {
  for(const kind of ["generate","edit"]) {
    const bad = route(kind,{invalid:true});
    const response = await bad.run(kind === "generate" ? {prompt:"Demo"} : {html,instruction:"Edit"});
    assert.equal(response.status,503);
    assert.equal(bad.calls.quota,1);
    assert.ok(bad.calls.provider > 0 && bad.calls.provider <= 3);
  }
});
