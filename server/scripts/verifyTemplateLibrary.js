const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const AdmZip = require("adm-zip");
const ExcelJS = require("exceljs");
const sharp = require("sharp");
const {
  importTemplateWorkbook,
  createTemplateWorkbookBuffer,
  addTemplateRegion,
  addTemplateCategory,
  appendTemplateImages,
  removeTemplateImage
} = require("../services/templateLibraryService");

async function createFixture(filePath) {
  const sourceImage = await sharp(path.join(__dirname, "../../assets/templates/t001.webp"))
    .png()
    .toBuffer();
  const workbook = new ExcelJS.Workbook();
  const lip = workbook.addWorksheet("唇部");
  lip.getCell("A1").value = "口红";
  lip.getCell("A2").value = "唇釉";
  lip.addImage(workbook.addImage({ buffer: sourceImage, extension: "png" }), {
    tl: { col: 1, row: 0 }, ext: { width: 100, height: 100 }
  });
  lip.addImage(workbook.addImage({ buffer: sourceImage, extension: "png" }), {
    tl: { col: 2, row: 1 }, ext: { width: 100, height: 100 }
  });
  const base = workbook.addWorksheet("底妆");
  base.getCell("A1").value = "粉底";
  base.addImage(workbook.addImage({ buffer: sourceImage, extension: "png" }), {
    tl: { col: 1, row: 0 }, ext: { width: 100, height: 100 }
  });
  await workbook.xlsx.writeFile(filePath);
}

async function main() {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "template-library-verify-"));
  const sourcePath = path.join(tempRoot, "fixture.xlsx");
  const assetsDir = path.join(tempRoot, "assets");
  try {
    await createFixture(sourcePath);
    const imported = await importTemplateWorkbook(sourcePath, { assetsDir });
    assert.equal(imported.manifest.total, 3);
    assert.match(imported.manifest.templates[0].url, /\?v=\d+$/);
    assert.match(imported.manifest.templates[0].thumbUrl, /\?v=\d+$/);
    assert.deepEqual(imported.manifest.templates.map((item) => [item.region, item.category]), [
      ["唇部", "口红"],
      ["唇部", "唇釉"],
      ["底妆", "粉底"]
    ]);
    assert.ok(await fs.stat(path.join(assetsDir, "templates", "t001.webp")));
    assert.ok(await fs.stat(path.join(assetsDir, "templates", "thumbs", "t003.webp")));
    await assert.rejects(
      () => addTemplateRegion({ name: "模板索引", assetsDir }),
      /保留名称/
    );

    const withRegion = await addTemplateRegion({ name: "颈部", assetsDir });
    assert.ok(withRegion.manifest.regions.some((region) => region.name === "颈部" && region.categories.length === 0));
    const withCategory = await addTemplateCategory({ region: "唇部", name: "唇膜", assetsDir });
    const lipMask = withCategory.manifest.regions.find((region) => region.name === "唇部")?.categories.find((category) => category.name === "唇膜");
    assert.ok(lipMask && lipMask.count === 0);
    const lipMaskName = lipMask.name;
    const sourceImage = await sharp(path.join(__dirname, "../../assets/templates/t001.webp")).png().toBuffer();
    const appended = await appendTemplateImages({
      region: "唇部",
      category: "唇膜",
      files: [{ buffer: sourceImage, originalname: "lip-mask.png" }],
      assetsDir
    });
    const appendedTemplate = appended.manifest.templates.find((template) => template.category === "唇膜");
    assert.equal(appendedTemplate.cell, "B3");
    assert.equal(appendedTemplate.imgName, "lip-mask.png");

    const removed = await removeTemplateImage({ id: appendedTemplate.id, assetsDir });
    assert.equal(removed.manifest.total, 3);
    assert.equal(removed.manifest.templates.some((template) => template.id === appendedTemplate.id), false);
    assert.equal(removed.manifest.regions.flatMap((region) => region.categories).find((category) => category.name === lipMaskName)?.count, 0);
    await assert.rejects(() => fs.stat(path.join(assetsDir, "templates", "t004.webp")));
    await assert.rejects(() => fs.stat(path.join(assetsDir, "templates", "thumbs", "t004.webp")));

    const exported = await createTemplateWorkbookBuffer({
      manifest: removed.manifest,
      assetsDir
    });
    const exportedPath = path.join(tempRoot, "exported.xlsx");
    await fs.writeFile(exportedPath, exported);
    const exportedZip = new AdmZip(exportedPath);
    const drawingXml = exportedZip.getEntries()
      .filter((entry) => /^xl\/drawings\/drawing\d+\.xml$/.test(entry.entryName))
      .map((entry) => entry.getData().toString("utf8"))
      .join("\n");
    assert.equal((drawingXml.match(/<xdr:oneCellAnchor/g) || []).length, 3);
    assert.equal((drawingXml.match(/<xdr:ext cx="[1-9]\d*" cy="[1-9]\d*"\/>/g) || []).length, 3);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(exportedPath);
    assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["唇部", "底妆", "颈部", "模板索引"]);
    assert.equal(workbook.worksheets[0].getCell("A1").text, "口红");
    assert.equal(workbook.worksheets[0].getCell("A2").text, "唇釉");
    assert.equal(workbook.worksheets[0].getCell("A3").text, "唇膜");
    assert.equal(workbook.worksheets[1].getCell("A1").text, "粉底");
    assert.equal(workbook.worksheets[0].getImages().length, 2);
    assert.equal(workbook.worksheets[1].getImages().length, 1);
    assert.equal(workbook.worksheets[2].getImages().length, 0);
    console.log(JSON.stringify({ ok: true, templates: removed.manifest.total, sheets: workbook.worksheets.length }, null, 2));
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
