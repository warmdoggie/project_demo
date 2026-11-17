const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createLatestOperationEpoch, createUnauthorizedSessionTransition } = require("../../app");

const appSource = fs.readFileSync(path.join(__dirname, "../../app.js"), "utf8");
const requestSource = appSource.slice(appSource.indexOf("async function apiRequest("), appSource.indexOf("\nconst errorEventConsole ="));
const loginSource = appSource.slice(appSource.indexOf("async function loadCurrentUser("), appSource.indexOf("\nfunction initAuthControls("));

function response(status, data) {
  return {
    ok: status === 200,
    status,
    json: async () => status === 200
      ? { success: true, data }
      : { success: false, error: { code: "UNAUTHORIZED", message: "Login is required" } }
  };
}

async function verifyDelayedResponse({ route, status, initialUser = null, logoutAfterLogin = false }) {
  let resolveOld;
  const oldResponse = new Promise((resolve) => { resolveOld = resolve; });
  const newUser = { id: "user-a", name: "New login" };
  const context = {
    API_BASE_URL: "",
    currentUser: initialUser,
    generationWorkspaceSessionEpoch: createLatestOperationEpoch(),
    modalOpen: false,
    fetch: async (url) => ["/api/auth/login", "/api/auth/logout"].includes(url) ? response(200, { user: newUser }) : oldResponse,
    updateAuthUI: (user) => {
      context.generationWorkspaceSessionEpoch.begin();
      context.currentUser = user;
    },
    hideAuthModal: () => { context.modalOpen = false; }
  };
  context.unauthorizedSessionTransition = createUnauthorizedSessionTransition({
    getCurrentUser: () => context.currentUser,
    clearCurrentUser: () => context.updateAuthUI(null),
    showLogin: () => { context.modalOpen = true; }
  });
  vm.runInNewContext(`${requestSource}\n${loginSource}`, context);
  const pending = route === "/api/auth/me"
    ? context.loadCurrentUser()
    : context.apiRequest(route).catch((error) => error);
  await context.loginUser("test@example.com", "test-only-password");
  assert.equal(context.currentUser.id, "user-a");
  if (logoutAfterLogin) await context.logoutUser();
  resolveOld(response(status, { user: { id: "old-user" } }));
  await pending;
  if (logoutAfterLogin) {
    assert.equal(context.currentUser, null, "an old response must not restore identity after logout");
  } else {
    assert.equal(context.currentUser?.name, "New login", `${route} (${status}): an old response must preserve the newer login`);
  }
  assert.equal(context.modalOpen, false, "an old 401 must not reopen the login modal");
  const currentFailure = await context.apiRequest("/api/tasks").catch((error) => error);
  if (status === 401) {
    assert.equal(currentFailure.status, 401);
    assert.equal(context.currentUser, null, "a 401 from the current session must still clear authentication");
    assert.equal(context.modalOpen, true, "a current-session 401 must still show login");
  }
}

async function main() {
  await verifyDelayedResponse({ route: "/api/tasks", status: 401 });
  await verifyDelayedResponse({ route: "/api/tasks", status: 401, initialUser: { id: "user-a" } });
  await verifyDelayedResponse({ route: "/api/auth/me", status: 401 });
  await verifyDelayedResponse({ route: "/api/auth/me", status: 200 });
  await verifyDelayedResponse({ route: "/api/auth/me", status: 200, logoutAfterLogin: true });
  await verifyDelayedResponse({ route: "/api/tasks", status: 401, logoutAfterLogin: true });
  console.log(JSON.stringify({ ok: true, cases: 6 }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
