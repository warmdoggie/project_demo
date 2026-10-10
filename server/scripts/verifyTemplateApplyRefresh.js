const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { refreshTemplateApplyLibrary } = require("../services/templateApplyLibraryService");
const { mergeTemplateLibraries } = require("../../templateApply");

async function writeImage(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, value);
}

async function run() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "frame-template-apply-refresh-"));
  const sourceDir = path.join(root, "source");
  const assetsDir = path.join(root, "assets");
  const lipCategory = "\u9762\u90e8";
  const lipSubcategory = "\u5507\u90e8";
  const newProduct = "\u65b0\u5546\u54c1";
  const oldProduct = "\u65e7\u5546\u54c1";
  const eyeCategory = "\u773c\u90e8";
  const materialsFolder = "\u7d20\u6750";
  try {
    await writeImage(path.join(sourceDir, lipCategory, lipSubcategory, newProduct, "001.avif"), "new-1");
    await writeImage(path.join(sourceDir, lipCategory, lipSubcategory, newProduct, "002.avif"), "new-2");
    await writeImage(path.join(sourceDir, eyeCategory, oldProduct, "002.jpg"), "old-2");
    await writeImage(path.join(sourceDir, eyeCategory, oldProduct, "003.jpg"), "new-page");
    await writeImage(path.join(sourceDir, lipCategory, lipSubcategory, newProduct, materialsFolder, "material-1.png"), "material-1");
    await fs.mkdir(assetsDir, { recursive: true });
    await fs.writeFile(path.join(assetsDir, "library.json"), JSON.stringify({
      version: 1,
      templates: [{
        id: "legacy-material-template",
        sourceFolder: `${lipCategory}/${lipSubcategory}/${newProduct}/${materialsFolder}`,
        pages: ["/legacy-material.png"],
        materials: []
      }]
    }), "utf8");

    const first = await refreshTemplateApplyLibrary({
      sourceDir,
      assetsDir,
      knownTemplateSources: [{ sourceFolder: `${eyeCategory}/${oldProduct}`, baselineFileCount: 1 }]
    });
    assert.equal(first.addedTemplates, 1, "new source folders should become new gallery cards");
    assert.equal(first.addedImages, 3, "new source folders and new pages in known folders should be imported");
    assert.equal(first.addedMaterials, 1, "template materials should be imported separately from template pages");
    assert.equal(first.skippedImages, 1, "known source folders should keep their existing image unchanged");
    const lipTemplate = first.templates.find((template) => template.sourceFolder.endsWith(newProduct));
    assert.equal(first.templates.length, 2, "the materials folder must not become another template card");
    assert.equal(first.templates.some((template) => template.sourceFolder.endsWith(`/${materialsFolder}`)), false,
      "refresh should remove legacy material-only template cards");
    assert.equal(lipTemplate.pages.length, 2, "materials must not be added to the template page list");
    assert.equal(lipTemplate.materials.length, 1, "the matching template should expose its materials");

    const second = await refreshTemplateApplyLibrary({
      sourceDir,
      assetsDir,
      knownTemplateSources: [{ sourceFolder: `${eyeCategory}/${oldProduct}`, baselineFileCount: 1 }]
    });
    assert.equal(second.addedTemplates, 0, "running refresh twice should not add another card");
    assert.equal(second.addedImages, 0, "running refresh twice should not duplicate images");
    assert.equal(second.addedMaterials, 0, "running refresh twice should not duplicate materials");

    const merged = mergeTemplateLibraries(
      [{ id: "existing", cover: "/old.jpg", pages: ["/old.jpg"] }],
      [
        { id: "existing", cover: "/new.jpg", pages: ["/old.jpg", "/new.jpg"] },
        { id: "new", cover: "/new-card.jpg", pages: ["/new-card.jpg"] }
      ]
    );
    assert.deepEqual(merged.find((template) => template.id === "existing").pages, ["/old.jpg", "/new.jpg"],
      "library merge should preserve old pages and append only new pages");
    assert.equal(merged.some((template) => template.id === "new"), true,
      "library merge should add newly imported cards");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

run().then(() => {
  console.log(JSON.stringify({ ok: true, cases: 9 }, null, 2));
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
