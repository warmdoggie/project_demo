const fs = require("fs");
const path = require("path");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const projectRoot = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const css = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");
const appJs = fs.readFileSync(path.join(projectRoot, "app.js"), "utf8");
const singleConversationWorkspace = fs.readFileSync(path.join(projectRoot, "singleConversationWorkspace.js"), "utf8");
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
expect(html.includes('<div class="app-shell dock-layout">'), "The application should use a dock layout");
expect(html.includes('<div class="app-dock" aria-label="应用 Dock">'), "The application should expose a semantic bottom dock");
expect(!html.includes('<aside class="sidebar">'), "The persistent sidebar should be removed");
const dockSection = html.slice(
  html.indexOf('<div class="app-dock"'),
  html.indexOf('<aside class="context-task-sidebar"')
);
expect(!dockSection.includes('class="brand"'), "The dock should not retain the FRAME brand tile");
expect(dockSection.includes('data-view="request" aria-label="主页"'), "The dock should expose a home button");
expect(dockSection.indexOf('data-view="request"') < dockSection.indexOf('data-view="promptOptimization"'), "Home should be the leftmost dock destination");
expect(!dockSection.includes('id="generationTaskSidebar"'), "The dock should not own generation task state");
expect(!dockSection.includes('generation-task-group-panel'), "The dock should not render task popovers");
expect(html.includes('<section class="view active" id="requestView">'), "The hero-only home page should be the initial view");
expect(!html.includes('<section class="view temu-prompt-view active" id="promptOptimizationView">'), "Suite planning should wait for dock navigation");
expect(/body\[data-view="request"\]\s+#requestView\s*>\s*:not\(\.studio-hero\)\s*\{[^}]*display:\s*none\s*!important;/.test(css), "Home should keep only the hero and hide legacy modules");
const homeHero = html.slice(
  html.indexOf('<section class="studio-hero">'),
  html.indexOf('</section>', html.indexOf('<section class="studio-hero">')) + 10
);
expect(/class="home-hero-mark"[\s\S]*?<svg[\s\S]*?<path/.test(homeHero), "The centered home hero should include a drawn sparkle mark");
expect(/body\[data-view="request"\]\s+#requestView\s*\{[^}]*min-height:\s*calc\(100vh\s*-\s*48px\);[^}]*display:\s*grid;[^}]*place-items:\s*center;/.test(css), "The home hero should occupy and center within the available viewport");
expect(/body\[data-view="request"\]\s+\.studio-hero\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*center;[^}]*border:\s*0;/.test(css), "The home lockup should form one centered horizontal composition");
expect(/\.home-hero-mark\s*\{[^}]*flex:\s*0\s+0\s+auto;[^}]*width:\s*clamp\(84px,\s*9vw,\s*132px\);/.test(css), "The sparkle mark should remain proportionate beside the title");
expect(/\.home-hero-mark\s*\{[^}]*color:\s*#ef6a32;/.test(css), "The home sparkle should use the orange creation accent");
expect(/\.home-hero-mark\s+path\s*\{[^}]*fill:\s*currentColor;[^}]*stroke:\s*none;/.test(css), "The home sparkle should render as a solid shape");
expect(/body\[data-view="request"\]\s+\.hero-copy\s+h2\s+em\s*\{[^}]*color:\s*#ef6a32;/.test(css), "The second home headline line should share the orange accent");
expect(homeHero.includes('class="home-hero-hint"') && homeHero.includes("移动到屏幕底部"), "The home hero should explain how to reveal the hidden dock");
expect(/class="suite-stack-icon"[^>]*>[\s\S]*?<rect[^>]*>[\s\S]*?<rect[^>]*>[\s\S]*?<rect/.test(dockSection), "The suite dock icon should use three stacked cards");
expect(!/requestedName === "suite"\s*\|\|\s*requestedName === "request"/.test(appJs), "Home navigation should no longer redirect to suite planning");
expect(/showView\(requestedView && views\[requestedView\] \? requestedView : "request"\)/.test(appJs), "The hero-only home should open by default");
const contextualTaskSidebar = html.slice(
  html.indexOf('<aside class="context-task-sidebar"'),
  html.indexOf('<main class="main">')
);
expect(contextualTaskSidebar.includes('id="generationTaskSidebar"'), "Generation tasks should live in a contextual sidebar");
expect(contextualTaskSidebar.includes('class="context-task-peek"') && contextualTaskSidebar.includes('<span>›</span>'), "Collapsed task sidebar should expose a centered chevron cue");
for (const workflow of ["suite", "single", "sku_image"]) {
  expect(contextualTaskSidebar.includes(`data-generation-task-group="${workflow}"`), `The contextual sidebar should retain ${workflow} tasks`);
}
expect(/generationWorkspaceTaskList\?\.setActiveWorkflow\?\.\(activeWorkflow\)/.test(appJs), "View navigation should isolate the active workflow task list");
const navigationLabels = [
  "主页",
  "AI 套图策划",
  "AI 单张制作",
  "AI SKU 图",
  "商品库",
  "AI 视觉研究",
  "保存历史",
  "美工工作台"
];
const navigationSection = html.slice(
  html.indexOf('<nav class="nav-list"'),
  html.indexOf("</nav>", html.indexOf('<nav class="nav-list"')) + 6
);
expect(/<button class="nav-item" data-view="single" hidden\s/.test(navigationSection), "The legacy AI single-image dock entry should remain in code but stay hidden");
expect(!navigationSection.includes('data-view="precision"'), "The retired precision dock entry must be removed");
expect(/<button class="nav-item" data-view="workspace" hidden\s/.test(navigationSection), "The artist workspace dock entry should remain in code but stay hidden");
expect(html.includes('id="singleView"'), "The hidden legacy single-image dock entry must keep its underlying workspace implementation");
expect(!html.includes('id="precisionView"'), "The retired precision workspace implementation must be removed");
expect(html.includes('id="workspaceView"'), "Hiding the artist workspace entry must keep its underlying page implementation");
const navigationItemCount = (navigationSection.match(/<button class="nav-item(?:\s|\")/g) || []).length;
expect(navigationItemCount > 0, "The dock should expose semantic navigation items");
expect((navigationSection.match(/class="nav-icon"/g) || []).length === navigationItemCount, "Every dock item should render one semantic navigation icon");
expect((navigationSection.match(/class="nav-label"/g) || []).length === navigationItemCount, "Every dock item should render an accessible tooltip label");
expect((navigationSection.match(/<svg\b/g) || []).length === navigationItemCount - 1, "Dock entries should use SVG icons except for the SKU letter mark");
expect((navigationSection.match(/class="nav-icon" aria-hidden="true"/g) || []).length === navigationItemCount, "Decorative dock icons should be hidden from assistive technology by their wrappers");
expect(/data-view="skuImage"[\s\S]*?<span class="nav-icon" aria-hidden="true"><span class="sku-letter-icon">S<\/span><\/span>/.test(navigationSection), "The SKU image dock entry should use an S letter icon");
expect(!/<span>[＋✦◇⌖▦▣◷✓]<\/span>/.test(navigationSection), "The dock should not use ambiguous character glyphs as navigation icons");
for (const label of navigationLabels) {
  expect(navigationSection.includes(`<span class="nav-label">${label}</span>`), `The dock should expose the ${label} label`);
}
expect(!navigationSection.includes("严格标注模式"), "The dock should remove the strict annotation entry");
expect(html.includes('data-method="singleConversation"'), "The method picker should expose conversational single-image creation");
expect(html.includes('id="singleConversationView"'), "Conversational single-image implementation should remain available for later tuning");
const singleConversationView = html.slice(
  html.indexOf('id="singleConversationView"'),
  html.indexOf('id="historyView"')
);
expect(!singleConversationView.includes('id="singleConversationImageType"'), "Conversational creation should rely on the user's prompt instead of an image-type selector");
expect(singleConversationView.includes('id="singleConversationFiles"'), "Conversational creation should expose one ordered P-image input");
expect(!singleConversationView.includes('id="singleConversationProductFiles"') && !singleConversationView.includes('id="singleConversationReferenceFiles"'), "Conversational creation should not split product and reference uploads");
expect(singleConversationView.includes('class="single-conversation-add-button"'), "Conversational creation should expose a direct add-image button");
expect(singleConversationView.includes('id="singleConversationModel"') && singleConversationView.includes('id="singleConversationRatio"'), "Conversational creation should expose model and image-ratio selectors");
expect(singleConversationView.includes('id="singleConversationResolution"'), "Conversational creation should expose a resolution selector");
expect(singleConversationView.includes('id="singleConversationTransparentBackground"'), "Conversational creation should expose an optional transparent-background selector");
expect(["1K", "2K", "4K"].every((resolution) => singleConversationView.includes(`value="${resolution}"`)), "Conversational resolution should offer 1K, 2K, and 4K choices");
expect(singleConversationView.includes('value="gpt-image-2"') && singleConversationView.includes('value="gemini-3-pro-image-preview-official"'), "Conversational creation should offer GPT and Nano image models");
expect(/<option value="gpt-image-2\.5-flare" selected>GPT Image 2\.5 Flare<\/option>/.test(singleConversationView), "Conversational creation should default to GPT Image 2.5 Flare");
expect(!singleConversationView.includes('data-product-card-workflow="singleConversation"'), "Conversational creation should not expose product-card selection");
expect(!singleConversationView.includes('singleConversationProduct') && !singleConversationView.includes('singleConversationAttachmentPanel'), "Conversational creation should not show a product-information popover");
expect(
  /filesInput\.disabled\s*=\s*state\.phase\s*===\s*"generating"/.test(singleConversationWorkspace),
  "Conversational reference uploads should remain available after a task exists"
);
const singleConversationMainRule = css.match(/\.single-conversation-main\s*\{([^}]*)\}/)?.[1] || "";
expect(
  /grid-template-rows:\s*minmax\(0,\s*1fr\)\s+auto/.test(singleConversationMainRule) &&
    /min-height:\s*0/.test(singleConversationMainRule),
  "Conversational single-image thread should shrink and scroll above an auto-sized composer"
);
const singleConversationBodyRule = css.match(/body\[data-view="singleConversation"\]\s*\{([^}]*)\}/)?.[1] || "";
expect(/overflow:\s*hidden/.test(singleConversationBodyRule),
  "Conversational single-image page should not scroll the composer out of view");
const singleConversationViewRule = css.match(/\.single-conversation-view\.active\s*\{([^}]*)\}/)?.[1] || "";
expect(
  /display:\s*grid/.test(singleConversationViewRule) &&
    /grid-template-rows:\s*auto\s+minmax\(0,\s*1fr\)/.test(singleConversationViewRule),
  "Conversational single-image view should reserve the remaining viewport for its shell"
);
const singleConversationShellRule = css.match(/\.single-conversation-shell\s*\{([^}]*)\}/)?.[1] || "";
expect(
  /grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(singleConversationShellRule) &&
    /min-height:\s*0/.test(singleConversationShellRule) &&
    /border:\s*0/.test(singleConversationShellRule) &&
    /border-radius:\s*0/.test(singleConversationShellRule) &&
    /background:\s*transparent/.test(singleConversationShellRule) &&
    /box-shadow:\s*none/.test(singleConversationShellRule),
  "Conversational single-image content should use the full width and fit its viewport row"
);
expect(
  /background:\s*transparent/.test(singleConversationMainRule),
  "Conversational single-image main area must not render a second full-page surface"
);
const suiteWorkflowRule = css.match(/\.suite-studio-workflow\s*\{([^}]*)\}/)?.[1] || "";
expect(
  /width:\s*min\(1660px,\s*100%\)/.test(suiteWorkflowRule),
  "The suite workflow should give every stage card the expanded canvas"
);
const suiteDeliveryCardRule = css.match(/\.suite-studio-stage-card\.is-delivery\s*\{([^}]*)\}/)?.[1] || "";
expect(
  /width:\s*min\(1660px,\s*100%\)/.test(suiteDeliveryCardRule),
  "The suite delivery card should expand with its workflow canvas"
);
const suiteStageCardRule = css.match(/\.suite-studio-stage-card\s*\{([^}]*)\}/)?.[1] || "";
expect(
  /width:\s*min\(1660px,\s*100%\)/.test(suiteStageCardRule),
  "The default suite stage card should use the expanded canvas too"
);
const suiteBasicInfoRule = css.match(/\.suite-studio-stage-card\.is-basic-info\s*\{([^}]*)\}/)?.[1] || "";
expect(
  /width:\s*min\(1660px,\s*100%\)/.test(suiteBasicInfoRule) && /min-height:\s*680px/.test(suiteBasicInfoRule),
  "The suite basic information card should use the expanded canvas and height"
);
const suiteMainRule = css.match(/body\[data-view="suiteStudio"\]\s+\.suite-studio-main\s*\{([^}]*)\}/)?.[1] || "";
expect(/padding:\s*30px 32px 80px/.test(suiteMainRule), "The suite workflow should use the larger horizontal canvas");
expect(!/suite-studio-stepper|suite-studio-step/.test(css), "The old suite progress stepper should be removed");
const singleConversationThreadRule = css.match(/\.single-conversation-thread\s*\{([^}]*)\}/)?.[1] || "";
expect(/overflow-y:\s*auto/.test(singleConversationThreadRule) && /min-height:\s*0/.test(singleConversationThreadRule),
  "Conversational messages should own the vertical scrollbar");
const singleConversationAttachmentToolsRule = css.match(/\.single-conversation-attachment-tools\s*\{([^}]*)\}/)?.[1] || "";
expect(
  /display:\s*flex;/.test(singleConversationAttachmentToolsRule) && /align-items:\s*center;/.test(singleConversationAttachmentToolsRule),
  "Conversational single-image attachment controls should stay aligned in one toolbar"
);
const singleConversationContextListRule = css.match(/\.single-conversation-context-list\s*\{([^}]*)\}/)?.[1] || "";
expect(
  /justify-content:\s*flex-start;/.test(singleConversationContextListRule),
  "Conversational P images should stay grouped at the left edge"
);
const singleConversationAddButtonRule = css.match(/\.single-conversation-add-button\s*\{([^}]*)\}/)?.[1] || "";
expect(/display:\s*grid;/.test(singleConversationAddButtonRule) && /cursor:\s*pointer;/.test(singleConversationAddButtonRule),
  "The direct image input should render as the composer add button");
expect(
  /if\s*\(name === "singleConversation"\)\s*document\.querySelector\("\.main"\)\.scrollTop\s*=\s*0;/.test(appJs),
  "Conversational single-image navigation should clear stale main-container scrolling"
);
const singleConversationMountStart = appJs.indexOf('if (name === "singleConversation" && !singleConversationWorkspace)');
const singleConversationMountSection = appJs.slice(
  singleConversationMountStart,
  appJs.indexOf('if (name === "visualResearch"', singleConversationMountStart)
);
expect(
  /pollJob:\s*\(\{\s*jobId,\s*onUpdate\s*\}\)\s*=>\s*GenerationLifecycle\.pollJob\(\{[\s\S]*?jobId,[\s\S]*?onUpdate[\s\S]*?fetchJob:\s*loadBackendGeneration/.test(singleConversationMountSection),
  "Conversational single-image polling should forward progress updates to the generation lifecycle"
);
expect(
  /openImage:\s*showImageLightbox/.test(singleConversationMountSection),
  "Conversational single-image results should open the shared image lightbox"
);
expect(html.includes('id="visualAnnotationView"'), "Strict annotation implementation should remain available without a navigation entry");
const dockLayer = css.slice(css.indexOf("BOTTOM APPLICATION DOCK"));
expect(dockLayer.includes("BOTTOM APPLICATION DOCK"), "The stylesheet should define an explicit bottom dock layer");
expect(/\.app-dock\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?bottom:\s*0;[\s\S]*?left:\s*50%;/.test(dockLayer), "The dock should float at the bottom center without consuming layout width");
expect(/\.dock-layout\s*\{[^}]*display:\s*block;/.test(dockLayer), "The dock layout should release the sidebar grid column");
expect(/\.dock-layout\s+\.main\s*\{[^}]*padding-bottom:\s*24px;/.test(dockLayer), "The hidden dock should release the workspace's bottom content area");
expect(/\.app-dock\s+\.nav-list\s*\{[^}]*margin:\s*0;/.test(dockLayer), "The dock navigation should clear the legacy sidebar margin");
expect(/\.app-dock\s+\.nav-item:hover\s*\{[^}]*transform:\s*none;/.test(dockLayer), "Dock button surfaces should remain inside the dock on hover");
expect(/\.app-dock\s+\.nav-item:hover\s+\.nav-icon\s*\{[^}]*transform:\s*scale\(1\.12\);/.test(dockLayer), "Only the dock glyph should magnify on hover");
expect(!/\.app-dock\s+\.nav-item:focus-visible\s+\.nav-label/.test(dockLayer), "Dock labels should not remain visible after a pointer click moves away");
expect(/\.context-task-sidebar\s*\{[\s\S]*?position:\s*fixed;/.test(dockLayer), "Generation tasks should use a fixed contextual sidebar");
expect(/\.context-task-sidebar\s*\{[\s\S]*?top:\s*18px;[\s\S]*?bottom:\s*18px;/.test(dockLayer), "Contextual task lists should use the newly available full page height");
expect(/\.context-task-sidebar\s*\{[\s\S]*?width:\s*46px;[\s\S]*?transition:\s*width\s+\.22s/.test(dockLayer), "The contextual task sidebar should start as a narrow animated rail");
expect(/\.context-task-sidebar\s*\{[\s\S]*?border-color:\s*transparent;[\s\S]*?background:\s*transparent;[\s\S]*?box-shadow:\s*none;/.test(dockLayer), "Collapsed task navigation should show no outer rail surface");
expect(/\.context-task-peek\s*\{[\s\S]*?top:\s*50%;[\s\S]*?border-radius:\s*50%;/.test(dockLayer), "The collapsed chevron cue should stay centered in a circle");
expect(/\.context-task-sidebar:is\(:hover,\s*:focus-within\)\s*\{[\s\S]*?width:\s*244px;[\s\S]*?background:\s*rgba\(245,\s*248,\s*253,\s*\.76\);/.test(dockLayer), "Hovering or focusing the task cue should reveal the full panel surface");
expect(/\.context-task-sidebar\s*>\s*\.generation-nav-group\s*\{[\s\S]*?opacity:\s*0;[\s\S]*?pointer-events:\s*none;/.test(dockLayer), "Collapsed task content should not remain interactive");
expect(/\.context-task-sidebar:is\(:hover,\s*:focus-within\)\s*>\s*\.generation-nav-group\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/.test(dockLayer), "Expanded task content should become visible and interactive");
expect(/\.context-task-sidebar\s+\.generation-task-group-panel\s*\{[^}]*grid-template-rows:\s*auto\s+minmax\(0,\s*1fr\)\s+auto;[^}]*height:\s*100%;[^}]*overflow:\s*hidden;/.test(dockLayer), "Expanded task panels should give their remaining height to the task list");
expect(/\.context-task-sidebar\s+\.generation-nav-group\.show-all\s+\.generation-task-list\s*\{[^}]*min-height:\s*0;[^}]*max-height:\s*none;[^}]*overflow-y:\s*auto;/.test(dockLayer), "Show-all task lists should scroll through the full sidebar height instead of stopping at the legacy cap");
expect(/:has\(\.context-task-sidebar:hover\)[\s\S]*?\.main\s*\{[^}]*margin-left:\s*270px;/.test(dockLayer), "Workspace content should make room while the task rail is expanded");
expect(/@media\s*\(min-width:\s*761px\)\s*and\s*\(hover:\s*hover\)[\s\S]*?\.app-dock\s*\{[^}]*transform:\s*translate\(-50%,\s*calc\(100%\s*-\s*9px\)\);/.test(dockLayer), "Desktop dock should collapse into a nine-pixel bottom reveal area");
expect(/\.app-dock::before\s*\{[^}]*width:\s*160px;[^}]*height:\s*5px;[^}]*border-radius:\s*999px;/.test(dockLayer), "Collapsed dock should expose a larger centered rounded line");
expect(/\.app-dock::after\s*\{[^}]*top:\s*100%;[^}]*height:\s*16px;/.test(dockLayer), "Expanded dock should bridge the pointer gap to the bottom edge");
expect(/\.app-dock:hover\s*\{[^}]*transform:\s*translate\(-50%,\s*-12px\);/.test(dockLayer), "Hovering the bottom reveal line should lift the full dock");
expect(!/\.app-dock(?::is\([^)]*focus|:has\([^)]*focus)/.test(dockLayer), "A clicked or focused control should not pin the dock open after the pointer leaves");
expect(/@media\s*\(max-width:\s*760px\)[\s\S]*?\.app-dock\s*\{[\s\S]*?bottom:\s*10px;/.test(dockLayer), "The dock should retain safe compact spacing on mobile");
expect(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.app-dock\s+\.nav-item\s*\{[^}]*transition:\s*none;/.test(dockLayer), "Dock motion should respect reduced-motion preferences");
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

console.log(JSON.stringify({ ok: true, cases: 72 }, null, 2));
