const { test, before, after } = require("node:test");
const { readFileSync } = require("node:fs");
const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
const { doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, query, where } = require("firebase/firestore");
const projectId = "demo-forgeai-security";
let env;
const now = "2026-12-16T00:00:00.000Z";
const project = { userId:"alice", name:"Website", prompt:"Make a website", html:"<html></html>", createdAt:now, updatedAt:now };
before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST.startsWith("127.0.0.1:")) throw new Error("Local emulator required");
  env = await initializeTestEnvironment({ projectId, firestore:{ rules:readFileSync("docs/firestore-review.rules","utf8") } });
});
after(async () => { if (env) await env.cleanup(); });
test("owner can create, reopen, query, edit and delete; others cannot read", async () => {
  const alice = env.authenticatedContext("alice").firestore();
  const bob = env.authenticatedContext("bob").firestore();
  const anon = env.unauthenticatedContext().firestore();
  const own = doc(alice,"projects","normal");
  await assertSucceeds(setDoc(own,project));
  await assertSucceeds(getDoc(own));
  await assertSucceeds(getDocs(query(collection(alice,"projects"),where("userId","==","alice"))));
  await assertFails(getDoc(doc(bob,"projects","normal")));
  await assertFails(getDoc(doc(anon,"projects","normal")));
  await assertFails(updateDoc(doc(bob,"projects","normal"),{name:"Stolen"}));
  await assertSucceeds(updateDoc(own,{name:"Edited",updatedAt:now}));
  await assertFails(updateDoc(own,{userId:"bob"}));
  await assertFails(updateDoc(own,{createdAt:"2027-01-01T00:00:00.000Z"}));
  await assertFails(updateDoc(own,{deploymentUrl:"https://example.com"}));
  await assertFails(updateDoc(own,{updatedAt:123}));
  await assertFails(updateDoc(own,{name:"a".repeat(201)}));
  await env.withSecurityRulesDisabled(async ctx => {
    await updateDoc(doc(ctx.firestore(),"projects","normal"),{deploymentUrl:"https://example.vercel.app",deploymentStatus:"live"});
  });
  await assertSucceeds(updateDoc(own,{name:"After deployment",updatedAt:now}));
  await assertSucceeds(deleteDoc(own));
});
test("forged ownership, dates and deployment fields are rejected on create",async()=>{
  const alice = env.authenticatedContext("alice").firestore();
  for(const [i,data] of [
    {...project,userId:"bob"}, {...project,createdAt:"bad"}, {...project,deploymentUrl:"https://example.com"},
    {...project,html:"x".repeat(900001)}, {...project,extra:true},
  ].entries()) await assertFails(setDoc(doc(alice,"projects","bad"+i),data));
});
test("server-only collections are inaccessible to authenticated clients",async()=>{
  const alice = env.authenticatedContext("alice").firestore();
  for(const path of ["aiUsage/alice/days/test","aiGlobalUsage/test","users/alice","deployments/test",
    "deploymentUsage/alice/months/test","deploymentGlobalUsage/test","stripeEvents/evt_test","unknown/test"]) {
    await assertFails(getDoc(doc(alice,path)));
    await assertFails(setDoc(doc(alice,path),{used:0}));
  }
});
