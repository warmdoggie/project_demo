const fs = require("node:fs/promises");
const path = require("node:path");
const AdmZip = require("adm-zip");
const ExcelJS = require("exceljs");
const sharp = require("sharp");

const DEFAULT_ASSETS_DIR = path.join(__dirname, "..", "..", "assets");
const XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const TEMPLATE_IMAGE_SIZE = 120;
const libraryWrites = new Map();

function serializeLibraryWrite(assetsDir = DEFAULT_ASSETS_DIR, operation) {
  const key = path.resolve(assetsDir);
  const previous = libraryWrites.get(key) || Promise.resolve();
  const result = previous.then(operation);
  const settled = result.then(() => undefined, () => undefined);
  libraryWrites.set(key, settled);
  void settled.then(() => {
    if (libraryWrites.get(key) === settled) libraryWrites.delete(key);
  });
  return result;
}

function cleanText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function cellText(cell) {
  if (Array.isArray(cell?.value?.richText)) return cleanText(cell.value.richText.map((item) => item.text || "").join(""));
  return cleanText(cell?.text || cell?.value);
}

function xmlEntry(zip, name) {
  const entry = zip.getEntry(name);
  return entry ? entry.getData().toString("utf8") : "";
}

function xmlAttributes(fragment) {
  return Object.fromEntries([...String(fragment || "").matchAll(/([A-Za-z_][\w:.-]*)="([^"]*)"/g)]
    .map((match) => [match[1], match[2]]));
}

function relationshipMap(xml) {
  return Object.fromEntries([...String(xml || "").matchAll(/<Relationship\b[^>]*\/?>/g)]
    .map((match) => {
      const attributes = xmlAttributes(match[0]);
      return [attributes.Id, attributes.Target];
    })
    .filter(([id, target]) => id && target));
}

function zipResolve(base, target) {
  return path.posix.normalize(path.posix.join(path.posix.dirname(base), target)).replace(/^\.\//, "");
}

function basename(value) {
  return path.posix.basename(String(value || "").replace(/\\/g, "/"));
}

function columnName(column) {
  let value = column;
  let result = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function parseCellAddress(address) {
  const match = String(address || "").match(/^([A-Z]+)(\d+)$/i);
  if (!match) return null;
  let column = 0;
  for (const character of match[1].toUpperCase()) column = column * 26 + character.charCodeAt(0) - 64;
  return { column, row: Number(match[2]) };
}

function templateLibraryError(code, message) {
  const error = new Error(message);
  error.status = 400;
  error.code = code;
  return error;
}

function cleanLibraryName(value, label, maxLength = 31) {
  const name = cleanText(value);
  if (!name) throw templateLibraryError("TEMPLATE_LIBRARY_NAME_REQUIRED", `${label}不能为空`);
  if (name.length > maxLength) throw templateLibraryError("TEMPLATE_LIBRARY_NAME_TOO_LONG", `${label}不能超过 ${maxLength} 个字符`);
  if (/[\\/:?*\[\]]/.test(name)) throw templateLibraryError("TEMPLATE_LIBRARY_NAME_INVALID", `${label}包含 Excel 不支持的字符`);
  return name;
}

function normalizeRegions(manifest = {}) {
  const regionMap = new Map();
  const sourceRegions = Array.isArray(manifest.regions) ? manifest.regions : [];
  sourceRegions.forEach((sourceRegion) => {
    const name = cleanText(sourceRegion?.name);
    if (!name || regionMap.has(name)) return;
    const categoryMap = new Map();
    (Array.isArray(sourceRegion.categories) ? sourceRegion.categories : []).forEach((sourceCategory) => {
      const categoryName = cleanText(sourceCategory?.name);
      if (!categoryName || categoryMap.has(categoryName)) return;
      categoryMap.set(categoryName, {
        name: categoryName,
        count: 0,
        row: Number.isInteger(Number(sourceCategory.row)) && Number(sourceCategory.row) > 0 ? Number(sourceCategory.row) : null
      });
    });
    regionMap.set(name, { name, categories: categoryMap });
  });

  (Array.isArray(manifest.templates) ? manifest.templates : []).forEach((template) => {
    const regionName = cleanText(template?.region);
    const categoryName = cleanText(template?.category);
    if (!regionName || !categoryName) return;
    if (!regionMap.has(regionName)) regionMap.set(regionName, { name: regionName, categories: new Map() });
    const region = regionMap.get(regionName);
    if (!region.categories.has(categoryName)) {
      region.categories.set(categoryName, { name: categoryName, count: 0, row: null });
    }
    const category = region.categories.get(categoryName);
    category.count += 1;
    const address = parseCellAddress(template.cell);
    if (address && (!category.row || address.row < category.row)) category.row = address.row;
  });

  return [...regionMap.values()].map((region) => {
    const usedRows = new Set([...region.categories.values()].map((category) => category.row).filter(Boolean));
    let nextRow = usedRows.size ? Math.max(...usedRows) + 1 : 1;
    return {
      name: region.name,
      categories: [...region.categories.values()].map((category) => {
        if (!category.row) {
          category.row = nextRow;
          nextRow += 1;
        }
        return category;
      })
    };
  });
}

function updateManifest(manifest, templates = manifest.templates, regions) {
  return {
    ...manifest,
    generatedAt: new Date().toISOString(),
    total: templates.length,
    regions: regions || normalizeRegions({ ...manifest, templates }),
    templates
  };
}

function categoryForRow(worksheet, row) {
  for (let currentRow = row; currentRow >= 1; currentRow -= 1) {
    const category = cellText(worksheet.getCell(currentRow, 1));
    if (category) return category;
  }
  return "";
}

function drawingAnchors(xml) {
  const matches = [...String(xml || "").matchAll(/<xdr:(oneCellAnchor|twoCellAnchor)\b[^>]*>([\s\S]*?)<\/xdr:\1>/g)];
  return matches.map((match) => {
    const body = match[2];
    const from = body.match(/<xdr:from\b[^>]*>([\s\S]*?)<\/xdr:from>/)?.[1] || "";
    const col = Number(from.match(/<xdr:col\b[^>]*>(\d+)<\/xdr:col>/)?.[1]);
    const row = Number(from.match(/<xdr:row\b[^>]*>(\d+)<\/xdr:row>/)?.[1]);
    const embed = body.match(/<a:blip\b[^>]*r:embed="([^"]+)"/)?.[1];
    const nameFragment = body.match(/<xdr:cNvPr\b[^>]*>/)?.[0] || "";
    const name = xmlAttributes(nameFragment).name || "";
    if (!Number.isInteger(col) || !Number.isInteger(row) || !embed) return null;
    return { col: col + 1, row: row + 1, embed, name };
  }).filter(Boolean);
}

function workbookSheets(zip) {
  const workbookXml = xmlEntry(zip, "xl/workbook.xml");
  const workbookRelationships = relationshipMap(xmlEntry(zip, "xl/_rels/workbook.xml.rels"));
  return [...workbookXml.matchAll(/<sheet\b[^>]*\/?>/g)].map((match) => {
    const attributes = xmlAttributes(match[0]);
    return {
      name: attributes.name,
      path: zipResolve("xl/workbook.xml", workbookRelationships[attributes["r:id"]] || "")
    };
  }).filter((sheet) => sheet.name && sheet.path);
}

function extractWorksheetImages(zip, worksheet, worksheetPath, sheetIndex) {
  const worksheetXml = xmlEntry(zip, worksheetPath);
  const drawingId = worksheetXml.match(/<drawing\b[^>]*r:id="([^"]+)"/)?.[1];
  if (!drawingId) return [];
  const worksheetRelsPath = path.posix.join(path.posix.dirname(worksheetPath), "_rels", `${basename(worksheetPath)}.rels`);
  const drawingTarget = relationshipMap(xmlEntry(zip, worksheetRelsPath))[drawingId];
  if (!drawingTarget) return [];
  const drawingPath = zipResolve(worksheetPath, drawingTarget);
  const drawingXml = xmlEntry(zip, drawingPath);
  const drawingRelationships = relationshipMap(xmlEntry(zip, path.posix.join(path.posix.dirname(drawingPath), "_rels", `${basename(drawingPath)}.rels`)));
  return drawingAnchors(drawingXml).map((anchor, index) => {
    const imageTarget = drawingRelationships[anchor.embed];
    const imagePath = imageTarget ? zipResolve(drawingPath, imageTarget) : "";
    const entry = imagePath ? zip.getEntry(imagePath) : null;
    if (!entry) return null;
    return {
      region: worksheet.name,
      sheetIndex,
      sourceOrder: index,
      row: anchor.row,
      col: anchor.col,
      cell: `${columnName(anchor.col)}${anchor.row}`,
      objectName: anchor.name,
      imageName: basename(imagePath),
      buffer: entry.getData(),
      category: categoryForRow(worksheet, anchor.row),
      visualMoved: false
    };
  }).filter((item) => item && item.category);
}

function resolveOverlappingImages(images, worksheet) {
  const grouped = new Map();
  images.forEach((image) => {
    const key = `${image.row}:${image.col}`;
    grouped.set(key, [...(grouped.get(key) || []), image]);
  });
  grouped.forEach((group) => {
    if (group.length < 2 || !group.some((image) => image.objectName)) return;
    group.filter((image) => !image.objectName).forEach((image) => {
      const movedCategory = categoryForRow(worksheet, image.row + 1);
      if (!movedCategory) return;
      image.row += 1;
      image.cell = `${columnName(image.col)}${image.row}`;
      image.category = movedCategory;
      image.visualMoved = true;
    });
  });
}

async function readTemplateWorkbook(filePath) {
  const zip = new AdmZip(filePath);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const images = [];
  workbookSheets(zip).forEach((sheetInfo, sheetIndex) => {
    const worksheet = workbook.getWorksheet(sheetInfo.name);
    if (!worksheet) return;
    const sheetImages = extractWorksheetImages(zip, worksheet, sheetInfo.path, sheetIndex);
    resolveOverlappingImages(sheetImages, worksheet);
    images.push(...sheetImages);
  });
  images.sort((left, right) => left.sheetIndex - right.sheetIndex
    || left.row - right.row
    || left.col - right.col
    || left.sourceOrder - right.sourceOrder);
  if (!images.length) throw new Error("Excel 中没有找到带有品类行的嵌入图片");
  const categorySequences = new Map();
  const cacheVersion = Date.now();
  const templates = images.map((image, index) => {
    const sequenceKey = `${image.region}\n${image.category}`;
    const sequence = (categorySequences.get(sequenceKey) || 0) + 1;
    categorySequences.set(sequenceKey, sequence);
    return {
      id: index + 1,
      region: image.region,
      category: image.category,
      cell: image.cell,
      imgName: image.imageName,
      objName: image.objectName,
      visualMoved: image.visualMoved,
      url: `/assets/templates/t${String(index + 1).padStart(3, "0")}.webp?v=${cacheVersion}`,
      thumbUrl: `/assets/templates/thumbs/t${String(index + 1).padStart(3, "0")}.webp?v=${cacheVersion}`,
      seq: sequence,
      buffer: image.buffer
    };
  });
  return {
    generatedFrom: path.basename(filePath),
    generatedAt: new Date().toISOString(),
    total: templates.length,
    regions: normalizeRegions({ templates }),
    templates
  };
}

function publicManifest(parsed) {
  return {
    generatedFrom: parsed.generatedFrom,
    generatedAt: parsed.generatedAt,
    total: parsed.total,
    regions: normalizeRegions(parsed),
    templates: parsed.templates.map(({ buffer, ...template }) => template)
  };
}

async function readTemplateManifest(assetsDir = DEFAULT_ASSETS_DIR) {
  const manifestPath = path.join(assetsDir, "templates.json");
  return JSON.parse(await fs.readFile(manifestPath, "utf8"));
}

async function writeTemplateManifest(manifest, assetsDir = DEFAULT_ASSETS_DIR) {
  const target = path.join(assetsDir, "templates.json");
  const temporary = `${target}.tmp-${Date.now()}-${process.pid}`;
  const output = publicManifest(updateManifest(manifest));
  try {
    await fs.writeFile(temporary, `${JSON.stringify(output, null, 2)}\n`, "utf8");
    await fs.rename(temporary, target);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return { manifest: output };
}

async function addTemplateRegion({ name, assetsDir = DEFAULT_ASSETS_DIR } = {}) {
  const regionName = cleanLibraryName(name, "部位");
  if (regionName === "模板索引") {
    throw templateLibraryError("TEMPLATE_LIBRARY_REGION_RESERVED", "“模板索引”是系统保留名称，请更换部位名称");
  }
  const manifest = await readTemplateManifest(assetsDir);
  const regions = normalizeRegions(manifest);
  if (regions.some((region) => region.name === regionName)) {
    throw templateLibraryError("TEMPLATE_LIBRARY_REGION_EXISTS", `部位“${regionName}”已存在`);
  }
  regions.push({ name: regionName, categories: [] });
  return writeTemplateManifest(updateManifest(manifest, manifest.templates, regions), assetsDir);
}

async function addTemplateCategory({ region, name, assetsDir = DEFAULT_ASSETS_DIR } = {}) {
  const regionName = cleanLibraryName(region, "部位");
  const categoryName = cleanLibraryName(name, "品类", 100);
  const manifest = await readTemplateManifest(assetsDir);
  const regions = normalizeRegions(manifest);
  const regionInfo = regions.find((item) => item.name === regionName);
  if (!regionInfo) throw templateLibraryError("TEMPLATE_LIBRARY_REGION_NOT_FOUND", `部位“${regionName}”不存在`);
  if (regionInfo.categories.some((category) => category.name === categoryName)) {
    throw templateLibraryError("TEMPLATE_LIBRARY_CATEGORY_EXISTS", `品类“${categoryName}”已存在`);
  }
  const rows = regionInfo.categories.map((category) => category.row).filter(Boolean);
  regionInfo.categories.push({ name: categoryName, count: 0, row: rows.length ? Math.max(...rows) + 1 : 1 });
  return writeTemplateManifest(updateManifest(manifest, manifest.templates, regions), assetsDir);
}

async function replaceTemplateAssets(stageDir, assetsDir) {
  const targetTemplates = path.join(assetsDir, "templates");
  const targetManifest = path.join(assetsDir, "templates.json");
  const backupSuffix = `.backup-${Date.now()}-${process.pid}`;
  const backupTemplates = `${targetTemplates}${backupSuffix}`;
  const backupManifest = `${targetManifest}${backupSuffix}`;
  const stageTemplates = path.join(stageDir, "templates");
  const stageManifest = path.join(stageDir, "templates.json");
  let movedTemplates = false;
  let movedManifest = false;
  try {
    await fs.rename(targetTemplates, backupTemplates).then(() => { movedTemplates = true; }).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    await fs.rename(targetManifest, backupManifest).then(() => { movedManifest = true; }).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    await fs.rename(stageTemplates, targetTemplates);
    await fs.rename(stageManifest, targetManifest);
    await fs.rm(backupTemplates, { recursive: true, force: true });
    await fs.rm(backupManifest, { force: true });
  } catch (error) {
    await fs.rm(targetTemplates, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(targetManifest, { force: true }).catch(() => undefined);
    if (movedTemplates) await fs.rename(backupTemplates, targetTemplates).catch(() => undefined);
    if (movedManifest) await fs.rename(backupManifest, targetManifest).catch(() => undefined);
    throw error;
  }
}

async function importTemplateWorkbook(filePath, { assetsDir = DEFAULT_ASSETS_DIR } = {}) {
  const parsed = await readTemplateWorkbook(filePath);
  await fs.mkdir(assetsDir, { recursive: true });
  const stageDir = await fs.mkdtemp(path.join(assetsDir, ".template-library-"));
  try {
    await fs.mkdir(path.join(stageDir, "templates", "thumbs"), { recursive: true });
    for (const template of parsed.templates) {
      const name = `t${String(template.id).padStart(3, "0")}.webp`;
      await sharp(template.buffer).webp({ quality: 90 }).toFile(path.join(stageDir, "templates", name));
      await sharp(template.buffer).resize({ width: 320, height: 320, fit: "cover", withoutEnlargement: true })
        .webp({ quality: 82 }).toFile(path.join(stageDir, "templates", "thumbs", name));
    }
    await fs.writeFile(path.join(stageDir, "templates.json"), `${JSON.stringify(publicManifest(parsed), null, 2)}\n`, "utf8");
    await replaceTemplateAssets(stageDir, assetsDir);
    return { manifest: publicManifest(parsed) };
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true });
  }
}

async function appendTemplateImages({ region, category, files, assetsDir = DEFAULT_ASSETS_DIR } = {}) {
  const regionName = cleanLibraryName(region, "部位");
  const categoryName = cleanLibraryName(category, "品类", 100);
  if (!Array.isArray(files) || files.length === 0) {
    throw templateLibraryError("TEMPLATE_LIBRARY_IMAGES_REQUIRED", "至少上传一张图片");
  }
  const manifest = await readTemplateManifest(assetsDir);
  const regions = normalizeRegions(manifest);
  const targetRegion = regions.find((item) => item.name === regionName);
  const targetCategory = targetRegion?.categories.find((item) => item.name === categoryName);
  if (!targetRegion) throw templateLibraryError("TEMPLATE_LIBRARY_REGION_NOT_FOUND", `部位“${regionName}”不存在`);
  if (!targetCategory) throw templateLibraryError("TEMPLATE_LIBRARY_CATEGORY_NOT_FOUND", `品类“${categoryName}”不存在`);

  const existingTemplates = Array.isArray(manifest.templates) ? manifest.templates : [];
  const targetRow = targetCategory.row || 1;
  const maxColumn = existingTemplates.reduce((max, template) => {
    if (template.region !== regionName) return max;
    const address = parseCellAddress(template.cell);
    return address?.row === targetRow ? Math.max(max, address.column) : max;
  }, 1);
  let nextId = existingTemplates.reduce((max, template) => Math.max(max, Number(template.id) || 0), 0) + 1;
  const cacheVersion = Date.now();
  const templates = [...existingTemplates];
  const stagedImages = [];
  files.forEach((file, index) => {
    if (!Buffer.isBuffer(file?.buffer) || !file.buffer.length) {
      throw templateLibraryError("TEMPLATE_LIBRARY_IMAGE_INVALID", "上传的图片内容为空");
    }
    const id = nextId + index;
    const filename = String(file.originalname || `template-${id}.png`).replace(/[\\/]/g, "_");
    const assetName = `t${String(id).padStart(3, "0")}.webp`;
    const cell = `${columnName(maxColumn + index + 1)}${targetRow}`;
    templates.push({
      id,
      region: regionName,
      category: categoryName,
      cell,
      imgName: filename,
      objName: "",
      visualMoved: false,
      url: `/assets/templates/${assetName}?v=${cacheVersion}`,
      thumbUrl: `/assets/templates/thumbs/${assetName}?v=${cacheVersion}`,
      seq: targetCategory.count + index + 1
    });
    stagedImages.push({ file, assetName });
  });

  await fs.mkdir(assetsDir, { recursive: true });
  const stageDir = await fs.mkdtemp(path.join(assetsDir, ".template-library-"));
  try {
    const currentTemplatesDir = path.join(assetsDir, "templates");
    const stageTemplatesDir = path.join(stageDir, "templates");
    await fs.cp(currentTemplatesDir, stageTemplatesDir, { recursive: true });
    await fs.mkdir(path.join(stageTemplatesDir, "thumbs"), { recursive: true });
    for (const { file, assetName } of stagedImages) {
      await sharp(file.buffer).webp({ quality: 90 }).toFile(path.join(stageTemplatesDir, assetName));
      await sharp(file.buffer).resize({ width: 320, height: 320, fit: "cover", withoutEnlargement: true })
        .webp({ quality: 82 }).toFile(path.join(stageTemplatesDir, "thumbs", assetName));
    }
    const updated = updateManifest({ ...manifest, regions }, templates);
    await fs.writeFile(path.join(stageDir, "templates.json"), `${JSON.stringify(publicManifest(updated), null, 2)}\n`, "utf8");
    await replaceTemplateAssets(stageDir, assetsDir);
    return { manifest: publicManifest(updated) };
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true });
  }
}

async function removeTemplateImage({ id, assetsDir = DEFAULT_ASSETS_DIR } = {}) {
  const imageId = Number(id);
  if (!Number.isInteger(imageId) || imageId <= 0) {
    throw templateLibraryError("TEMPLATE_LIBRARY_IMAGE_INVALID", "图片编号无效");
  }
  const manifest = await readTemplateManifest(assetsDir);
  const templates = Array.isArray(manifest.templates) ? manifest.templates : [];
  const target = templates.find((template) => Number(template.id) === imageId);
  if (!target) {
    const error = templateLibraryError("TEMPLATE_LIBRARY_IMAGE_NOT_FOUND", `图片“${imageId}”不存在`);
    error.status = 404;
    throw error;
  }

  const remaining = templates.filter((template) => Number(template.id) !== imageId);
  const remainingPaths = new Set(remaining.flatMap((template) => [
    assetPathFromUrl(template.url, assetsDir),
    assetPathFromUrl(template.thumbUrl, assetsDir)
  ]));
  const candidates = [
    assetPathFromUrl(target.url, assetsDir),
    assetPathFromUrl(target.thumbUrl, assetsDir)
  ].filter((filePath, index, all) => filePath && all.indexOf(filePath) === index && !remainingPaths.has(filePath));
  const moved = [];
  let result;
  try {
    for (const filePath of candidates) {
      const backupPath = `${filePath}.delete-${Date.now()}-${process.pid}`;
      try {
        await fs.rename(filePath, backupPath);
        moved.push({ filePath, backupPath });
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    result = await writeTemplateManifest(
      updateManifest(manifest, remaining, normalizeRegions({ ...manifest, templates: remaining })),
      assetsDir
    );
  } catch (error) {
    for (const { filePath, backupPath } of moved.reverse()) {
      await fs.rename(backupPath, filePath).catch(() => undefined);
    }
    throw error;
  }
  await Promise.all(moved.map(({ backupPath }) => fs.rm(backupPath, { force: true })));
  return result;
}

function assetPathFromUrl(url, assetsDir) {
  const pathname = String(url || "").split("?")[0].replace(/^\//, "");
  return path.join(path.dirname(assetsDir), pathname);
}

function ensureWorksheetCategory(sheet, row, category) {
  const cell = sheet.getCell(row, 1);
  if (!cell.value) cell.value = category;
  sheet.getRow(row).height = 150;
}

async function createTemplateWorkbookBuffer({ manifest, assetsDir = DEFAULT_ASSETS_DIR } = {}) {
  const workbook = new ExcelJS.Workbook();
  const regions = normalizeRegions(manifest);
  const imageIds = new Map();
  for (const regionInfo of regions) {
    const sheet = workbook.addWorksheet(regionInfo.name);
    sheet.getColumn(1).width = 24;
    const regionTemplates = manifest.templates.filter((item) => item.region === regionInfo.name);
    const maxTemplateColumn = regionTemplates.reduce((max, template) => Math.max(max, parseCellAddress(template.cell)?.column || 0), 0);
    for (let column = 2; column <= Math.max(20, maxTemplateColumn + 1); column += 1) sheet.getColumn(column).width = 18;
    regionInfo.categories.forEach((category) => ensureWorksheetCategory(sheet, category.row, category.name));
    for (const template of regionTemplates) {
      const address = parseCellAddress(template.cell);
      if (!address) continue;
      ensureWorksheetCategory(sheet, address.row, template.category);
      const filePath = assetPathFromUrl(template.url, assetsDir);
      let imageId = imageIds.get(filePath);
      if (!imageId) {
        const jpeg = sharp(filePath).jpeg({ quality: 88, chromaSubsampling: "4:4:4" });
        imageId = workbook.addImage({ buffer: await jpeg.toBuffer(), extension: "jpeg" });
        imageIds.set(filePath, imageId);
      }
      sheet.addImage(imageId, {
        tl: { col: address.column - 1, row: address.row - 1 },
        ext: { width: TEMPLATE_IMAGE_SIZE, height: TEMPLATE_IMAGE_SIZE }
      });
    }
  }
  const index = workbook.addWorksheet("模板索引");
  index.columns = [
    { header: "ID", key: "id", width: 8 },
    { header: "部位", key: "region", width: 14 },
    { header: "品类", key: "category", width: 24 },
    { header: "单元格", key: "cell", width: 12 },
    { header: "原图文件", key: "imgName", width: 18 },
    { header: "对象名", key: "objName", width: 14 },
    { header: "视觉修正", key: "visualMoved", width: 12 },
    { header: "顺序", key: "seq", width: 8 }
  ];
  manifest.templates.forEach((template) => index.addRow(template));
  index.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  index.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF536BB9" } };
  index.autoFilter = { from: "A1", to: `H${manifest.templates.length + 1}` };
  return workbook.xlsx.writeBuffer();
}

module.exports = {
  DEFAULT_ASSETS_DIR,
  XLSX_CONTENT_TYPE,
  addTemplateCategory: (options) => serializeLibraryWrite(options?.assetsDir, () => addTemplateCategory(options)),
  addTemplateRegion: (options) => serializeLibraryWrite(options?.assetsDir, () => addTemplateRegion(options)),
  appendTemplateImages: (options) => serializeLibraryWrite(options?.assetsDir, () => appendTemplateImages(options)),
  createTemplateWorkbookBuffer,
  importTemplateWorkbook: (filePath, options) => serializeLibraryWrite(options?.assetsDir, () => importTemplateWorkbook(filePath, options)),
  publicManifest,
  readTemplateWorkbook,
  removeTemplateImage: (options) => serializeLibraryWrite(options?.assetsDir, () => removeTemplateImage(options))
};
