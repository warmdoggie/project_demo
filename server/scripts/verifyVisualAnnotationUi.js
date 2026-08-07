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
    }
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

assert.match(css, /\.visual-annotation-workbench-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/s, "desktop workbench columns should be balanced");
assert.match(css, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.visual-annotation-workbench-layout\s*\{[^}]*grid-template-columns:\s*1fr/s, "the workbench should stack below 760px");
assert.match(css, /\.visual-annotation-[^{]*:focus-visible/, "visual annotation controls should preserve a visible focus treatment");
const visualCssStart = css.indexOf("VISUAL ANNOTATION WORKBENCH");
const visualCssEnd = css.indexOf("END VISUAL ANNOTATION WORKBENCH");
assert.ok(visualCssStart >= 0 && visualCssEnd > visualCssStart, "the scoped visual annotation CSS layer should have explicit boundaries");
const visualCss = css.slice(visualCssStart, visualCssEnd);
assert.ok(!/(^|\n)\s*(#|body\b|html\b|\.view\b)/.test(visualCss), "new CSS should remain scoped to visual annotation classes");
assert.ok(!/100vh|overflow-y\s*:\s*(auto|scroll)/.test(visualCss), "the shell should avoid fixed viewport heights and internal page scrolling");

assert.match(html, /<script src="visualAnnotationState\.js"><\/script>/, "the state helper should load in the browser");
assert.match(html, /<script src="visualAnnotationWorkspace\.js"><\/script>/, "the workspace controller should load in the browser");
assert.ok(app.includes("visualAnnotationView"), "the views map should register the visual annotation view");
assert.ok(app.includes("FrameVisualAnnotationWorkspace.create"), "view activation should call the dedicated controller");
assert.ok(app.includes("request: apiRequest") && app.includes("getCurrentUser: () => currentUser"), "the controller should reuse request and current-user access");
assert.equal(packageJson.scripts["verify:visual-annotation-ui"], "node server/scripts/verifyVisualAnnotationUi.js", "package.json should register the focused verifier");

console.log(JSON.stringify({ ok: true, domains: 15, layout: "balanced-two-column" }, null, 2));
