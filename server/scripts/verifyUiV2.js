const fs = require("fs");
const path = require("path");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const projectRoot = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const css = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");
const appJs = fs.readFileSync(path.join(projectRoot, "app.js"), "utf8");
const serverIndex = fs.readFileSync(path.join(projectRoot, "server", "index.js"), "utf8");
const v2Layer = css.slice(css.indexOf("UI V2 HIGH-SPECIFICITY SURFACE LAYER"));

expect(html.includes('data-theme="day"'), "UI V2 should be fixed to the day theme");
expect(!html.includes("themeSwitch"), "UI V2 should not render a theme switch");
expect(css.includes("UI V2 HIGH-SPECIFICITY SURFACE LAYER"), "UI V2 should define an explicit high-specificity surface layer");
expect(/html\[data-theme="day"\]\s+:is\([^}]*\.panel/.test(css), "UI V2 glass surfaces should outrank legacy day selectors");
expect(/\.main::before/.test(css) && /\.main::after/.test(css), "UI V2 should provide visible background light fields behind glass surfaces");
expect(css.includes("--glass-edge-highlight"), "UI V2 should define an inner edge highlight token");
expect(!/108,\s*207,\s*180|112,\s*204,\s*181|#48a993/i.test(v2Layer), "UI V2 active layer should not contain decorative mint hues");
expect(/\.main::before[\s\S]*?top:\s*-18rem;[\s\S]*?left:\s*-18rem;/.test(v2Layer), "UI V2 hero light field should stay outside the central content area");
const featuredCardsRule = v2Layer.match(/:is\(\.method-card\.primary-method[\s\S]*?\)\s*\{([\s\S]*?)\}/)?.[1] || "";
expect(featuredCardsRule && !featuredCardsRule.includes("radial-gradient"), "UI V2 method cards should not stack corner color gradients");
expect(v2Layer.includes("UI V2 NEUTRAL INNER SURFACES"), "UI V2 should override legacy warm inner surfaces");
expect(/html\[data-theme="day"\]\s+:is\(\.artboard-canvas,\s*\.single-canvas-area\)/.test(v2Layer), "UI V2 should explicitly neutralize canvas backgrounds");
expect(/html\[data-theme="day"\]\s+:is\(\.selected-artboard-info[\s\S]*?background:\s*rgba\(255,\s*255,\s*255,\s*\.52\)/.test(v2Layer), "UI V2 should use neutral glass for inner information surfaces");
expect(v2Layer.includes("UI V2 CLEAN DECORATIVE DETAILS"), "UI V2 should define a cleanup layer for residual decorative colors");
expect(/html\[data-theme="day"\]\s+\.method-card::after\s*\{[\s\S]*?display:\s*none;/.test(v2Layer), "UI V2 method cards should not render colored corner ornaments");
expect(/html\[data-theme="day"\]\s+:is\(\.single-output-empty\s*>\s*span,\s*\.prompt-context\s*>\s*span\)[\s\S]*?background:\s*rgba\(255,\s*255,\s*255,\s*\.5\)/.test(v2Layer), "UI V2 spark markers should use neutral glass backgrounds");
expect(/html\[data-theme="day"\]\s+\.reference-visual\s*\{[\s\S]*?background:\s*rgba\(255,\s*255,\s*255,\s*\.56\);[\s\S]*?background-image:\s*none;/.test(v2Layer), "UI V2 reference upload should use a neutral cold-white surface");
expect(/html\[data-theme="day"\]\s+\.hero-signal\s*\{[\s\S]*?background:\s*transparent;[\s\S]*?background-image:\s*none;/.test(v2Layer), "UI V2 hero signal should have no circular fill");
expect(/<article class="assistant-message(?:\s+assistant-status-card)?" hidden>/.test(html), "UI V2 should hide the initial assistant placeholder copy");
expect(/<div class="selected-artboard-info" hidden>/.test(html), "UI V2 should hide the initial unselected-image placeholder copy");
expect(/assistantMessage\.hidden\s*=\s*false/.test(appJs), "UI V2 should reveal assistant feedback when workflow state changes");
expect(v2Layer.includes("UI V2 AUTH DIALOG"), "UI V2 should define an explicit light-theme auth dialog layer");
expect(/html\[data-theme="day"\]\s+\.auth-dialog\s*\{[\s\S]*?background:\s*rgba\(250,\s*252,\s*255,\s*\.94\)/.test(v2Layer), "UI V2 auth dialog should use an opaque readable glass surface");
expect(/html\[data-theme="day"\]\s+\.auth-modal\s*\{[\s\S]*?background:\s*rgba\(35,\s*46,\s*65,\s*\.28\)/.test(v2Layer), "UI V2 auth overlay should dim without muddying the dialog");
expect(/html\[data-theme="day"\]\s+\.auth-dialog input\s*\{[\s\S]*?background:\s*rgba\(255,\s*255,\s*255,\s*\.9\)/.test(v2Layer), "UI V2 auth inputs should remain bright and legible");
expect(/html\[data-theme="day"\]\s+\.stats-grid article:first-child\s*\{[\s\S]*?background:\s*rgba\(255,\s*255,\s*255,\s*\.58\);[\s\S]*?background-image:\s*none;/.test(v2Layer), "UI V2 first workspace statistic should not retain a warm paper fill");
expect(/html\[data-theme="day"\]\s+\.user-card\s*\{[\s\S]*?background:\s*rgba\(255,\s*255,\s*255,\s*\.56\);/.test(v2Layer), "UI V2 user card should use a neutral glass surface");
for (const directory of ["ui-original-legacy", "ui-redesign-industrial", "ui-redesign-liquid-glass"]) {
  expect(!fs.existsSync(path.join(projectRoot, directory)), `Stored UI directory should be removed: ${directory}`);
}
expect(!serverIndex.includes('app.use("/ui-v2"'), "The obsolete UI V2 mirror route should be removed");
expect(!serverIndex.includes('app.use("/ui-legacy"'), "The obsolete legacy UI route should be removed");
expect(html.includes('<div class="app-shell sidebar-collapsed">'), "Sidebar should be collapsed in the initial HTML");
expect(!html.includes('id="sidebarToggle"'), "Sidebar should not render a manual expand toggle");
expect(!appJs.includes("sidebarToggle"), "Sidebar should not bind a removed expand toggle");
expect(!css.includes("sidebar-toggle"), "Sidebar should not retain expand-toggle styles");
const navigationLabels = [
  "选择制作方式",
  "AI 套图策划",
  "AI 单张制作",
  "AI SKU 图",
  "精确需求制作",
  "商品库",
  "AI 视觉研究",
  "保存历史",
  "美工工作台"
];
const navigationSection = html.slice(
  html.indexOf('<nav class="nav-list"'),
  html.indexOf("</nav>", html.indexOf('<nav class="nav-list"')) + 6
);
const navigationItemCount = (navigationSection.match(/<button class="nav-item(?:\s|\")/g) || []).length;
expect(navigationItemCount > 0, "Sidebar should expose semantic navigation items");
expect((navigationSection.match(/class="nav-icon"/g) || []).length === navigationItemCount, "Every sidebar item should render one semantic navigation icon");
expect((navigationSection.match(/class="nav-label"/g) || []).length === navigationItemCount, "Every sidebar item should render one navigation label");
expect((navigationSection.match(/<svg[^>]+aria-hidden="true"/g) || []).length === navigationItemCount, "Every sidebar SVG icon should be decorative to assistive technology");
expect(!/<span>[＋✦◇⌖▦▣◷✓]<\/span>/.test(navigationSection), "Sidebar should not use ambiguous character glyphs as navigation icons");
for (const label of navigationLabels) {
  expect(navigationSection.includes(`<span class="nav-label">${label}</span>`), `Sidebar should expose the ${label} label`);
}
expect(!navigationSection.includes("严格标注模式"), "Sidebar should remove the strict annotation entry");
expect(!html.includes('data-method="singleConversation"'), "The method picker should hide conversational single-image creation");
expect(html.includes('id="singleConversationView"'), "Conversational single-image implementation should remain available for later tuning");
expect(html.includes('id="visualAnnotationView"'), "Strict annotation implementation should remain available without a navigation entry");
expect(/@media\s*\(max-width:\s*1050px\)\s*\{\s*\.app-shell\.sidebar-collapsed\s*\{/.test(css), "Responsive sidebar styles should preserve the collapsed base state");
expect(/@media\s*\(min-width:\s*761px\)\s*and\s*\(hover:\s*hover\)[\s\S]*?\.app-shell\.sidebar-collapsed:has\(\.sidebar:hover\)/.test(css), "Collapsed sidebar should preview-expand on hover-capable desktop devices");
expect(/\.app-shell\.sidebar-collapsed:has\(\.sidebar :focus-visible\)/.test(css), "Collapsed sidebar should preview-expand for keyboard focus");
expect(/\.app-shell[^{]*\{[^}]*transition:\s*grid-template-columns\s+\.2s/.test(css), "Sidebar grid width should transition smoothly");
expect(/\.nav-icon\s+svg\s*\{[^}]*stroke:\s*currentColor;[^}]*stroke-linecap:\s*round;[^}]*stroke-linejoin:\s*round;/.test(css), "Sidebar SVG icons should share the semantic line-icon style");
expect(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.app-shell[\s\S]*?transition:\s*none/.test(css), "Sidebar transitions should respect reduced-motion preferences");
expect(/@media\s*\(max-width:\s*760px\)[\s\S]*?\.app-shell\s+\.nav-label\s*\{\s*display:\s*none;/.test(css), "Mobile top navigation should stay compact");
expect(/@media\s*\(max-width:\s*760px\)[\s\S]*?\.app-shell\s+\.brand\s*\{[^}]*padding:\s*0;/.test(css), "Mobile brand spacing should keep navigation aligned");
expect(/@media\s*\(max-width:\s*760px\)[\s\S]*?\.app-shell\.sidebar-collapsed\s+\.sidebar,\s*\.app-shell:not\(\.sidebar-collapsed\)\s+\.sidebar\s*\{[^}]*padding:\s*9px\s+10px;/.test(css), "Mobile sidebar padding should stay stable");
const authControlsSection = appJs.slice(
  appJs.indexOf("function initAuthControls()"),
  appJs.indexOf("function workflowAssets")
);
const loginUserSection = appJs.slice(
  appJs.indexOf("async function loginUser"),
  appJs.indexOf("async function logoutUser")
);
expect(!authControlsSection.includes('document.querySelector("#authModal")'), "Auth controls should not bind backdrop dismissal");
expect(authControlsSection.includes('close?.addEventListener("click", hideAuthModal)'), "Auth close button should remain the manual dismissal control");
expect(loginUserSection.includes("hideAuthModal();"), "Successful login should still dismiss the auth modal");
const singleCreatorShellRule = css.match(
  /body\[data-view="single"\]\s+\.single-creator-shell,\s*body\[data-view="single"\]\s+\.single-creator-shell\.revision-open\s*\{([^}]*)\}/
)?.[1] || "";
expect(/height:\s*auto;/.test(singleCreatorShellRule), "Single-image workspace should allow the square preview to extend the page");
expect(/body\[data-view="single"\]\s*\{[^}]*overflow-y:\s*auto;/.test(css), "Single-image workspace should scroll vertically");
const squarePreviewCss = css.slice(css.indexOf("/* Single-image square preview */"));
expect(
  /@media\s*\(max-width:\s*1280px\)[\s\S]*?body\[data-view="single"\]\s+\.single-creator-shell,[\s\S]*?grid-template-columns:\s*220px minmax\(0,\s*1fr\)/.test(squarePreviewCss),
  "Single-image workspace should preserve a usable canvas column below 1280 pixels"
);
expect(
  /@media\s*\(max-width:\s*900px\)[\s\S]*?body\[data-view="single"\]\s+\.single-creator-shell,[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(squarePreviewCss),
  "Single-image workspace should stack into one column at 900 pixels"
);

console.log(JSON.stringify({ ok: true, cases: 63 }, null, 2));
