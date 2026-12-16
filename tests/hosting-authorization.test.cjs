const {test, before, after} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const {createHash} = require("node:crypto");

const env = {
  VERCEL_TOKEN:"test-only-token", FORGEAI_SITE_PROJECT_ID:"prj_site",
  FORGEAI_BUILDER_PROJECT_ID:"prj_builder", FORGEAI_SITE_PROJECT_NAME:"forgeai-sites",
  VERCEL_TEAM_ID:"team_test"
};
const previous = Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
before(()=>Object.assign(process.env,env));
after(()=>{ for (const [k,v] of Object.entries(previous)) if(v===undefined)delete process.env[k];else process.env[k]=v; });
const html="<!DOCTYPE html><html><body>Coffee Bean</body></html>";
const month = new Date().toISOString().slice(0,7);
const id = createHash("sha256").update(JSON.stringify(["owner","project1",month,html])).digest("hex");

function harness(options={}) {
  const records = new Map([["projects/project1",{userId:options.otherOwner?"other":"owner",name:"Coffee Bean"}]]);
  if(options.record) records.set("deployments/"+id,options.record);
  if(options.used) records.set("deploymentUsage/owner/months/"+month,{used:options.used});
  if(options.used) records.set("deploymentGlobalUsage/"+month,{used:options.used});
  const calls = {reads:0,posts:0,transactions:0};
  function ref(path) {
    return {path,id:path.split("/").pop(),doc:n=>ref(path+"/"+n),collection:n=>ref(path+"/"+n),
      get:async()=>({exists:records.has(path),data:()=>records.get(path)}),
      update:async v=>records.set(path,{...records.get(path),...v})};
  }
  const db = {collection:ref,runTransaction:async fn=>{
    calls.transactions++;
    return fn({get:r=>r.get(),set:(r,v)=>records.set(r.path,{...records.get(r.path),...v}),
      create:(r,v)=>records.set(r.path,v),update:(r,v)=>records.set(r.path,{...records.get(r.path),...v})});
  }};
  const fetch = async (url,opts)=>{
    assert.match(url,/teamId=team_test/);
    if(opts.method==="POST") {
      calls.posts++;
      assert.equal(JSON.parse(opts.body).project,"prj_site");
      if(options.reject) return Response.json({error:{message:"Not authorized"}},{status:403});
      return Response.json({id:"dpl_demo",readyState:"READY",url:"demo.vercel.app"});
    }
    calls.reads++;
    if(options.preflightDenied)return Response.json({error:{message:"Not authorized"}},{status:403});
    return Response.json({id:options.wrongProject?"prj_builder":"prj_site",name:"forgeai-sites"});
  };
  const code=ts.transpileModule(fs.readFileSync("app/api/deploy/route.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports={};
  const modules={"next/server":{NextResponse:Response},"../../../lib/firebase-admin":{getAdminAuth:()=>({verifyIdToken:async()=>({uid:"owner"})}),getAdminDb:()=>db},"../../../lib/billing":{FREE_DEPLOYMENTS_PER_MONTH:1,hasVerifiedPro:()=>false},"node:crypto":{createHash}};
  new Function("require","exports","fetch",code)(n=>{assert.ok(n in modules,n);return modules[n]},exports,fetch);
  const run=()=>exports.POST(new Request("https://example.test/api/deploy",{method:"POST",headers:{authorization:"Bearer local-test","Content-Type":"application/json"},body:JSON.stringify({projectId:"project1",html,name:"Coffee Bean"})}));
  return {run,calls,records};
}

test("hosting access rejection does not reserve quota",async()=>{
  const h=harness({preflightDenied:true});
  assert.equal((await h.run()).status,503);
  assert.deepEqual(h.calls,{reads:1,posts:0,transactions:0});
});
test("preflight rejects a wrong hosting destination",async()=>{
  const h=harness({wrongProject:true});
  assert.equal((await h.run()).status,503);
  assert.equal(h.calls.transactions,0);
});
test("non-owner cannot reach hosting API",async()=>{
  const h=harness({otherOwner:true});
  assert.equal((await h.run()).status,403);
  assert.equal(h.calls.reads,0);
});
test("legacy authorization failure can be retried once with existing allowance",async()=>{
  const h=harness({used:1,record:{userId:"owner",projectId:"project1",status:"failed",error:"Not authorized",deploymentId:null}});
  assert.equal((await h.run()).status,200);
  assert.equal(h.calls.posts,1);
  assert.equal(h.records.get("deployments/"+id).authorizationRetryUsed,true);
  assert.equal(h.records.get("deploymentUsage/owner/months/"+month).used,1);
  assert.equal((await h.run()).status,200);
  assert.equal(h.calls.posts,1);
});
test("explicit provider authorization denial permits only one retry",async()=>{
  const h=harness({reject:true});
  assert.equal((await h.run()).status,502);
  assert.equal(h.records.get("deployments/"+id).errorCode,"provider_authorization");
  assert.equal((await h.run()).status,502);
  assert.equal((await h.run()).status,409);
  assert.equal(h.calls.posts,2);
});
test("ambiguous failed deployments are not retried",async()=>{
  const h=harness({used:1,record:{userId:"owner",projectId:"project1",status:"failed",error:"Deployment service timed out.",deploymentId:null}});
  assert.equal((await h.run()).status,409);
  assert.equal(h.calls.posts,0);
});
