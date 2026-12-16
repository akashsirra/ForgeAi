const { test } = require("node:test");
const assert = require("node:assert/strict");
const { initializeApp, deleteApp } = require("firebase/app");
const { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signOut,
  sendPasswordResetEmail, verifyPasswordResetCode, confirmPasswordReset,
  signInWithEmailAndPassword } = require("firebase/auth");

test("password reset preserves account identity and invalidates the old password", async () => {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.match(host || "", /^127\.0\.0\.1:\d+$/);
  const projectId = "demo-forgeai-security";
  const app = initializeApp({ apiKey:"fake-local-key", projectId, authDomain: projectId + ".firebaseapp.com" });
  try {
    const auth = getAuth(app);
    connectAuthEmulator(auth, "http://" + host, {disableWarnings:true});
    const email = "recovery-test@example.invalid";
    const initial = await createUserWithEmailAndPassword(auth,email,"Old-test-password-123");
    const uid = initial.user.uid;
    await signOut(auth);
    await sendPasswordResetEmail(auth,email);
    const response = await fetch("http://" + host + "/emulator/v1/projects/" + projectId + "/oobCodes");
    assert.equal(response.status,200);
    const { oobCodes } = await response.json();
    const reset = oobCodes.find(item => item.email === email && item.requestType === "PASSWORD_RESET");
    assert.ok(reset?.oobCode);
    assert.equal(await verifyPasswordResetCode(auth,reset.oobCode),email);
    await confirmPasswordReset(auth,reset.oobCode,"New-test-password-456");
    await assert.rejects(signInWithEmailAndPassword(auth,email,"Old-test-password-123"));
    const recovered = await signInWithEmailAndPassword(auth,email,"New-test-password-456");
    assert.equal(recovered.user.uid,uid);
    await signOut(auth);
    await assert.rejects(confirmPasswordReset(auth,reset.oobCode,"Another-test-password-789"));
  } finally { await deleteApp(app); }
});
