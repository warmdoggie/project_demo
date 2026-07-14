# Liquid Glass UI V2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create an isolated, day-only liquid-glass UI V2 while leaving the root UI untouched.

**Architecture:** Copy the three browser assets to `ui-redesign-liquid-glass/` and preserve all existing markup ids and backend calls. Replace theme switching with one immutable day token set, then add an override layer that gives the background, navigation, panels, controls, and dialog components distinct translucent depth.

**Tech Stack:** Static HTML, CSS custom properties, vanilla JavaScript, existing Node verification scripts.

## Global Constraints

- Never edit root `index.html`, `styles.css`, or `app.js` for this visual experiment.
- The V2 copy must remain API-compatible with the existing Express service.
- Keep only the day palette; no dark or magenta/focus visual mode or selector may remain in V2.
- Use gradients and blur only to create depth; foreground copy and controls must remain readable.

---

### Task 1: Create the isolated V2 browser asset copy — complete

**Files:**
- Create: `ui-redesign-liquid-glass/index.html`
- Create: `ui-redesign-liquid-glass/styles.css`
- Create: `ui-redesign-liquid-glass/app.js`

**Interfaces:**
- Consumes: Root browser assets with established DOM ids and `/api` requests.
- Produces: A standalone V2 asset directory that uses same-directory `styles.css` and `app.js` links.

- [ ] **Step 1: Add a V2 asset-presence test**

Run:

```powershell
Test-Path ui-redesign-liquid-glass/index.html
```

Expected: `False` before the V2 directory exists.

- [ ] **Step 2: Copy the root browser assets**

Run:

```powershell
Copy-Item index.html, styles.css, app.js -Destination ui-redesign-liquid-glass
```

- [ ] **Step 3: Verify the copy is complete**

Run:

```powershell
Test-Path ui-redesign-liquid-glass/index.html; Test-Path ui-redesign-liquid-glass/styles.css; Test-Path ui-redesign-liquid-glass/app.js
```

Expected: three `True` values.

### Task 2: Remove theme switching and make day tokens the sole V2 theme — complete

**Files:**
- Modify: `ui-redesign-liquid-glass/index.html`
- Modify: `ui-redesign-liquid-glass/app.js`
- Modify: `ui-redesign-liquid-glass/styles.css`

**Interfaces:**
- Consumes: Existing root-derived page markup and `data-theme` selectors.
- Produces: Fixed `data-theme="day"` markup and V2 CSS with no `night` or `focus` selectors.

- [ ] **Step 1: Add a failing static theme-removal assertion**

Run:

```powershell
Select-String -Path ui-redesign-liquid-glass/app.js,ui-redesign-liquid-glass/styles.css -Pattern 'COLOR_THEMES|themeSwitch|data-theme="focus"|data-theme="night"'
```

Expected: matches before removal.

- [ ] **Step 2: Remove the theme switch markup and JavaScript**

Delete the `#themeSwitch` button and remove `THEME_STORAGE_KEY`, `COLOR_THEMES`, `COLOR_THEME_LABELS`, `getSavedTheme`, `setColorTheme`, and the theme click listener. Set `<html lang="zh-CN" data-theme="day">`.

- [ ] **Step 3: Collapse theme tokens to the V2 default and delete focus overrides**

Move the day token values to `:root`, remove `html[data-theme="focus"]` and all `html[data-theme="focus"]` overrides, and replace the remaining day-qualified overrides with V2 base selectors.

- [ ] **Step 4: Verify no old theme behavior remains**

Run:

```powershell
rg -n 'COLOR_THEMES|themeSwitch|data-theme="focus"|data-theme="night"' ui-redesign-liquid-glass
```

Expected: no matches.

### Task 3: Apply liquid-glass depth to V2 surfaces — complete

**Files:**
- Modify: `ui-redesign-liquid-glass/styles.css`

**Interfaces:**
- Consumes: Existing V2 class names such as `.app-shell`, `.sidebar`, `.panel`, `.method-card`, `.upload-box`, and `.modal`.
- Produces: The classes retain their behavior while gaining consistent background depth and focus states.

- [ ] **Step 1: Add a failing token assertion**

Run:

```powershell
rg -n -- '--glass-|backdrop-filter: blur' ui-redesign-liquid-glass/styles.css
```

Expected: no V2 glass token matches before the new layer is added.

- [ ] **Step 2: Add the V2 visual layer**

Append a documented V2 CSS override layer with `--glass-*` tokens, diffuse pseudo-element background light fields, and surface rules for the sidebar, topbar, panels, cards, inputs, uploads, dialogs, buttons, and hover/focus states. Use `backdrop-filter` with a solid-color fallback via the same background declaration.

- [ ] **Step 3: Verify V2 depth primitives are present**

Run:

```powershell
rg -n -- '--glass-|backdrop-filter: blur|\.app-shell::before|\.panel' ui-redesign-liquid-glass/styles.css
```

Expected: glass tokens and V2 depth selectors are reported.

### Task 4: Validate the isolated V2 assets — complete

**Files:**
- Test: `ui-redesign-liquid-glass/app.js`
- Test: Root project verification suite

**Interfaces:**
- Consumes: Final V2 browser assets and unchanged root application.
- Produces: Evidence that V2 parses and root behavior was not regressed.

- [ ] **Step 1: Syntax-check the V2 script**

Run:

```powershell
node --check ui-redesign-liquid-glass/app.js
```

Expected: exit code 0 and no output.

- [ ] **Step 2: Check whitespace errors in V2 assets**

Run:

```powershell
git diff --check -- ui-redesign-liquid-glass
```

Expected: no output.

- [ ] **Step 3: Run the existing root verification suite**

Run:

```powershell
npm run verify
```

Expected: all verification scripts pass; the root UI remains untouched.
