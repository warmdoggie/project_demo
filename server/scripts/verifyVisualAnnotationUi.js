const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");

const projectRoot = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(path.join(projectRoot, file), "utf8");
const exists = (file) => fs.existsSync(path.join(projectRoot, file));

for (const file of ["visualAnnotationState.js", "visualAnnotationWorkspace.js"]) {
  assert.ok(exists(file), `${file} should exist`);
}

const state = require(path.join(projectRoot, "visualAnnotationState.js"));
const workspace = require(path.join(projectRoot, "visualAnnotationWorkspace.js"));
const html = read("index.html");
const css = read("styles.css");
const app = read("app.js");
const packageJson = JSON.parse(read("package.json"));

assert.deepEqual(
  state.domainProgress(
    ["a", "b", "c", "d"].map((fieldId) => ({ fieldId })),
    {
      a: { state: "observed" },
      b: { state: "unknown", error: "需要复核" },
      c: { state: "draft" }
    },
    ["a", "b"]
  ),
  { total: 4, confirmed: 2, errors: 1 },
  "domain progress should derive confirmed and error counts from field values"
);
assert.equal(state.fieldWasModified(null, { state: "observed" }), false, "a missing prefill is not a modification");
assert.equal(state.fieldWasModified({ state: "unknown" }, { state: "unknown" }), false, "equal prefill and current values are unchanged");
assert.equal(state.fieldWasModified({ state: "unknown" }, { state: "observed" }), true, "a changed prefill is modified");

const fakeSections = ["project", "import", "prefill", "workbench", "adjudication"].map((name) => ({
  dataset: { visualAnnotationSection: name },
  hidden: false
}));
const controller = workspace.create({
  request: async () => ({}),
  getCurrentUser: () => ({ id: "user-1" }),
  root: { querySelectorAll: () => fakeSections }
});
assert.equal(controller.getActiveSection(), "project", "the controller should select the project section initially");
assert.equal(fakeSections.filter((section) => !section.hidden).length, 1, "the controller should reveal exactly one section");
controller.showSection("workbench");
assert.equal(controller.getActiveSection(), "workbench", "the controller should switch inner sections");
assert.equal(fakeSections.find((section) => !section.hidden).dataset.visualAnnotationSection, "workbench", "the requested section should be visible");

assert.match(html, /<button[^>]+class="nav-item"[^>]+data-view="visualAnnotation"[^>]*>[\s\S]*?视觉标注[\s\S]*?<\/button>/, "the sidebar should expose the visual annotation view");
assert.match(html, /<section[^>]+id="visualAnnotationView"[^>]+class="[^"]*visual-annotation-view[^"]*"/, "the visual annotation top-level view should exist");
for (const section of ["project", "import", "prefill", "workbench", "adjudication"]) {
  assert.match(html, new RegExp(`<section[^>]+data-visual-annotation-section="${section}"[^>]+hidden`), `${section} should be a controller-selected hidden section`);
}

const viewStart = html.indexOf('id="visualAnnotationView"');
const viewEnd = html.indexOf("</main>", viewStart);
const viewHtml = html.slice(viewStart, viewEnd);
assert.ok(viewStart >= 0 && viewEnd > viewStart, "the visual annotation view should be inside the main page");
assert.match(viewHtml, /class="visual-annotation-workbench-layout"/, "the workbench should expose the balanced layout host");
assert.match(viewHtml, /<figure[^>]+class="visual-annotation-evidence-stage"/, "the workbench should use a figure for image evidence");
assert.match(viewHtml, /<svg[^>]+class="visual-annotation-evidence-overlay"/, "the evidence stage should include an SVG overlay");
assert.match(viewHtml, /class="visual-annotation-domain-accordion"/, "the workbench should expose the domain accordion host");
const domainButtons = [...viewHtml.matchAll(/<button\b[^>]*class="visual-annotation-domain-toggle"[^>]*aria-expanded="(?:true|false)"[^>]*aria-controls="([^"]+)"[^>]*>/g)];
assert.equal(domainButtons.length, 15, "all 15 domain headers should be real accordion buttons");
const domainPanelIds = domainButtons.map((match) => match[1]);
assert.equal(new Set(domainPanelIds).size, 15, "every domain button should control a unique panel");
domainPanelIds.forEach((panelId) => assert.ok(viewHtml.includes(`id="${panelId}"`), `${panelId} should identify a domain panel`));
assert.equal((viewHtml.match(/<h3 class="visual-annotation-domain-heading">\s*<button\b/g) || []).length, 15, "each domain button should have a semantic heading");
assert.equal((viewHtml.match(/aria-expanded="true"/g) || []).length, 1, "exactly one domain should begin expanded");
assert.match(viewHtml, /id="visualAnnotationAutosaveStatus"[^>]+role="status"[^>]+aria-live="polite"/, "autosave should have an independent live status");
assert.match(viewHtml, /class="visual-annotation-progress"[^>]+aria-label=/, "the footer should expose progress as a separate region");
assert.match(viewHtml, /<progress\b/, "the footer should use native progress controls");
assert.match(viewHtml, /<button[^>]+id="visualAnnotationCompleteNext"[^>]*>完成并下一张<\/button>/, "completion should use a real button");
assert.match(viewHtml, /<(input|select)\b/, "the field shell should use native form controls");
assert.ok(!/(预填组|盲标组|对照组|控制组|\b(?:prefill|blind|control|comparison|assisted|manual)\s+(?:arm|group)\b)/i.test(viewHtml), "participant-facing UI should not expose group labels");

for (const [label, source] of [
  ["state helper", read("visualAnnotationState.js")],
  ["visual annotation markup", viewHtml]
]) {
  assert.ok(!/["'`]\/api\//i.test(source), `${label} should not contain Task 8-9 API paths`);
  assert.ok(!/\b(?:fetch|apiRequest|request|upload)\s*\(/.test(source), `${label} should not invoke business requests`);
  assert.ok(!/\b(?:XMLHttpRequest|WebSocket|EventSource)\b/.test(source), `${label} should not create network transports`);
  assert.ok(!/(?:provider|search|generat(?:e|ion)|crawler?|crawl|模型|搜索|生成|爬虫)/i.test(source), `${label} should not expose provider, search, generation, or crawler behavior`);
}

const workspaceSource = read("visualAnnotationWorkspace.js");
const allowedAdminEndpoints = [
  /^\/api\/auth\/users$/,
  /^\/api\/reference-assets\/upload$/,
  /^\/api\/visual-annotations\/projects$/,
  /^\/api\/visual-annotations\/projects\/\$\{[^}]+\}\/import-preview$/,
  /^\/api\/visual-annotations\/projects\/\$\{[^}]+\}\/samples\/activate$/,
  /^\/api\/visual-annotations\/projects\/\$\{[^}]+\}\/prefill\/(?:estimate|approve)$/,
  /^\/api\/visual-annotations\/projects\/\$\{[^}]+\}\/submissions\/current$/,
  /^\/api\/visual-annotations\/projects\/\$\{[^}]+\}\/samples\/\$\{[^}]+\}\/return$/,
  /^\/api\/visual-annotations\/projects\/\$\{[^}]+\}\/samples\/\$\{[^}]+\}\/image$/
];
const workspaceEndpoints = [...workspaceSource.matchAll(/["'`]((?:\/api\/)[^"'`]*)["'`]/g)].map((match) => match[1]);
assert.ok(workspaceEndpoints.length >= 7, "the controller should expose the approved administrator endpoints");
workspaceEndpoints.forEach((endpoint) => {
  assert.ok(allowedAdminEndpoints.some((pattern) => pattern.test(endpoint)), `administrator endpoint is outside Task 8 scope: ${endpoint}`);
});
assert.ok(!/\/(?:draft|submit|adjudications|resolve)(?:[\/"'`]|$)/i.test(workspaceSource), "Task 9 draft, submit, adjudication, and resolve requests must remain absent");
assert.ok(!/\b(?:XMLHttpRequest|WebSocket|EventSource|fetch)\b/.test(workspaceSource), "the workspace controller should use injected transports only");
assert.ok(!/(?:search|generat(?:e|ion)|crawler?|crawl)/i.test(workspaceSource), "the workspace controller should not expose search, generation, or crawler behavior");
const workspaceControlSource = workspaceSource.replace(/\baria-live\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
assert.ok(!/\b(?:live|provider)\b[^\n<]*(?:select|option|button)|<(?:select|option|button)[^>]*>[^<]*(?:live|provider)/i.test(workspaceControlSource), "live/provider controls must remain absent");

assert.match(css, /\.visual-annotation-workbench-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/s, "desktop workbench columns should be balanced");
assert.match(css, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.visual-annotation-workbench-layout\s*\{[^}]*grid-template-columns:\s*1fr/s, "the workbench should stack below 760px");
assert.match(css, /\.visual-annotation-[^{]*:focus-visible/, "visual annotation controls should preserve a visible focus treatment");
const visualCssStart = css.indexOf("VISUAL ANNOTATION WORKBENCH");
const visualCssEnd = css.indexOf("END VISUAL ANNOTATION WORKBENCH");
assert.ok(visualCssStart >= 0 && visualCssEnd > visualCssStart, "the scoped visual annotation CSS layer should have explicit boundaries");
const visualCss = css.slice(visualCssStart, visualCssEnd);
assert.ok(!/(^|\n)\s*(#|body\b|html\b|\.view\b)/.test(visualCss), "new CSS should remain scoped to visual annotation classes");
assert.ok(!/100vh|overflow-y\s*:\s*(auto|scroll)/.test(visualCss), "the shell should avoid fixed viewport heights and internal page scrolling");
const imageFrameRule = visualCss.match(/\.visual-annotation-image-frame\s*\{[^}]*\}/s)?.[0] || "";
assert.doesNotMatch(imageFrameRule, /aspect-ratio/, "the evidence overlay must not be normalized against a square letterbox container");
assert.match(visualCss, /\.visual-annotation-image-frame img\s*\{[^}]*width:\s*100%[^}]*height:\s*auto/s, "the rendered image must define the evidence overlay bounds");

const scriptSources = [...html.matchAll(/<script\b[^>]*\bsrc=(["'])([^"']+)\1[^>]*>\s*<\/script>/g)].map((match) => match[2]);
const stateScriptIndex = scriptSources.indexOf("visualAnnotationState.js");
const workspaceScriptIndex = scriptSources.indexOf("visualAnnotationWorkspace.js");
const appScriptIndex = scriptSources.indexOf("app.js");
assert.ok(stateScriptIndex >= 0, "the state helper should load in the browser");
assert.ok(workspaceScriptIndex >= 0, "the workspace controller should load in the browser");
assert.ok(appScriptIndex >= 0, "the root app script should load in the browser");
assert.ok(stateScriptIndex < workspaceScriptIndex && workspaceScriptIndex < appScriptIndex, "visual annotation scripts should load state before workspace before app");

const visualViewDefinitions = [...app.matchAll(/visualAnnotation\s*:\s*\{\s*el\s*:\s*document\.querySelector\(\s*["']#visualAnnotationView["']\s*\)/g)];
assert.equal(visualViewDefinitions.length, 1, "the views map should bind visualAnnotation to #visualAnnotationView exactly once");
const showViewStart = app.indexOf("function showView(requestedName) {");
const showViewEnd = app.indexOf('\n\ndocument.querySelectorAll(".nav-item").forEach', showViewStart);
assert.ok(showViewStart >= 0 && showViewEnd > showViewStart, "showView source should be extractable");
const showViewSource = app.slice(showViewStart, showViewEnd);
assert.match(
  showViewSource,
  /if\s*\(\s*name\s*===\s*["']visualAnnotation["']\s*&&\s*!visualAnnotationWorkspace\s*\)\s*\{\s*visualAnnotationWorkspace\s*=\s*window\.FrameVisualAnnotationWorkspace\.create\(\s*\{\s*request\s*:\s*apiRequest\s*,\s*getCurrentUser\s*:\s*\(\s*\)\s*=>\s*currentUser\s*,\s*root\s*:\s*views\.visualAnnotation\.el\s*,?\s*\}\s*\)\s*;\s*\}/,
  "showView should reach cached visualAnnotation controller creation with request, current user, and the registered view root"
);
const updateAuthStart = app.indexOf("function updateAuthUI(user) {");
const updateAuthEnd = app.indexOf("\n}\n\nfunction showAuthModal", updateAuthStart) + 2;
const updateAuthSource = app.slice(updateAuthStart, updateAuthEnd);
assert.match(updateAuthSource, /previousIdentityKey[\s\S]*views\.visualAnnotation\.el\.classList\.contains\(["']active["']\)[\s\S]*showView\(["']workspace["']\)/, "an account change must leave the top-level visual annotation view");
assert.equal(packageJson.scripts["verify:visual-annotation-ui"], "node server/scripts/verifyVisualAnnotationUi.js", "package.json should register the focused verifier");

console.log(JSON.stringify({ ok: true, domains: 15, layout: "balanced-two-column" }, null, 2));
