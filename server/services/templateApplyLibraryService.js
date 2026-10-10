const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const DEFAULT_SOURCE_DIR = process.env.TEMU_BESTSELLER_DIR || "C:\\Users\\EDY\\Desktop\\TEMU爆款积累";
const DEFAULT_ASSETS_DIR = path.join(__dirname, "..", "..", "assets", "template-apply");
const MANIFEST_FILE = "library.json";
const IMAGE_EXTENSIONS = new Set([".avif", ".gif", ".jpeg", ".jpg", ".png", ".webp"]);
const MATERIALS_DIRECTORY = "\u7d20\u6750";

const KNOWN_TEMPLATE_SOURCES = [
  { templateId: "eyebrow-pencil", sourceFolder: "眼部/眉笔/601102485386165", baselineFileCount: 14 },
  { templateId: "eyeshadow", sourceFolder: "眼部/眼影/605617699802089", baselineFileCount: 7 },
  { templateId: "lip-liner", sourceFolder: "面部/唇部/唇线/601099526880163", baselineFileCount: 13 },
  { templateId: "lip-gloss", sourceFolder: "面部/唇部/唇蜜/4982731632038055635", baselineFileCount: 15 },
  { templateId: "blush", sourceFolder: "面部/腮红/605893517230992", baselineFileCount: 14 }
];

function toPosix(value) {
  return String(value || "").replaceAll(path.sep, "/").replaceAll("\\", "/");
}

function sourceCategory(sourceFolder) {
  const parts = toPosix(sourceFolder).split("/").filter(Boolean);
  if (parts[0] === "眼部") return { category: "eye", categoryLabel: "眼部" };
  if (parts[0] === "面部" && parts[1] === "唇部") return { category: "lip", categoryLabel: "唇部" };
  if (parts[0] === "面部" && parts[1] === "腮红") return { category: "blush", categoryLabel: "腮红" };
  return null;
}

function templateIdFor(sourceFolder) {
  return `temu-${crypto.createHash("sha1").update(toPosix(sourceFolder)).digest("hex").slice(0, 12)}`;
}

function templateError(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

async function listImageFiles(directory, relativeDirectory = "") {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const absolutePath = path.join(directory, entry.name);
    const relativePath = toPosix(path.join(relativeDirectory, entry.name));
    if (entry.isDirectory()) {
      files.push(...await listImageFiles(absolutePath, relativePath));
      continue;
    }
    if (IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push({ absolutePath, relativePath, fileName: entry.name });
    }
  }
  return files;
}

async function scanSource(sourceDir) {
  let files;
  try {
    files = await listImageFiles(sourceDir);
  } catch (error) {
    if (error.code === "ENOENT") throw templateError("TEMPLATE_APPLY_SOURCE_NOT_FOUND", `图库源目录不存在：${sourceDir}`, 404);
    throw error;
  }
  const groups = new Map();
  files.forEach((file) => {
    const pathParts = toPosix(file.relativePath).split("/").filter(Boolean);
    const materialsIndex = pathParts.indexOf(MATERIALS_DIRECTORY);
    const sourceFolder = materialsIndex >= 0
      ? pathParts.slice(0, materialsIndex).join("/")
      : toPosix(path.posix.dirname(file.relativePath));
    const category = sourceCategory(sourceFolder);
    if (!category || sourceFolder === ".") return;
    const group = groups.get(sourceFolder) || { sourceFolder, ...category, files: [], materials: [] };
    if (materialsIndex >= 0) group.materials.push(file);
    else group.files.push(file);
    groups.set(sourceFolder, group);
  });
  return [...groups.values()].sort((left, right) => left.sourceFolder.localeCompare(right.sourceFolder));
}

async function readManifest(assetsDir) {
  try {
    const value = JSON.parse(await fs.readFile(path.join(assetsDir, MANIFEST_FILE), "utf8"));
    return { version: 1, templates: Array.isArray(value.templates) ? value.templates : [] };
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, templates: [] };
    throw error;
  }
}

async function writeManifest(manifest, assetsDir) {
  await fs.mkdir(assetsDir, { recursive: true });
  const target = path.join(assetsDir, MANIFEST_FILE);
  const temporary = `${target}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(temporary, `${JSON.stringify({ version: 1, templates: manifest.templates }, null, 2)}\n`, "utf8");
  await fs.rename(temporary, target);
}

function publicTemplate(template) {
  const pages = Array.isArray(template.pages) ? template.pages : [];
  return {
    id: template.id,
    title: template.title,
    category: template.category,
    categoryLabel: template.categoryLabel,
    description: template.description,
    cover: template.cover || pages[0] || "",
    pages,
    materials: Array.isArray(template.materials) ? template.materials : [],
    sourceFolder: template.sourceFolder,
    sourceFiles: Array.isArray(template.sourceFiles) ? template.sourceFiles : []
  };
}

async function refreshTemplateApplyLibrary({
  sourceDir = DEFAULT_SOURCE_DIR,
  assetsDir = DEFAULT_ASSETS_DIR,
  knownTemplateSources = KNOWN_TEMPLATE_SOURCES
} = {}) {
  const groups = await scanSource(sourceDir);
  const manifest = await readManifest(assetsDir);
  const templates = manifest.templates.filter((template) => {
    const sourceParts = toPosix(template.sourceFolder).split("/").filter(Boolean);
    return !sourceParts.includes(MATERIALS_DIRECTORY);
  });
  const knownByFolder = new Map((knownTemplateSources || []).map((item) => [toPosix(item.sourceFolder), item]));
  let addedImages = 0;
  let addedMaterials = 0;
  let addedTemplates = 0;
  let skippedImages = 0;

  for (const group of groups) {
    const known = knownByFolder.get(group.sourceFolder);
    let template = templates.find((item) => item.sourceFolder === group.sourceFolder);
    const baselineCount = Math.max(0, Number(known?.baselineFileCount) || 0);
    const existingSourceFiles = new Set(Array.isArray(template?.sourceFiles) ? template.sourceFiles : []);
    const existingMaterialSourceFiles = new Set(Array.isArray(template?.materialSourceFiles) ? template.materialSourceFiles : []);
    if (!template && known) {
      const baselineFiles = group.files.slice(0, baselineCount);
      baselineFiles.forEach((file) => existingSourceFiles.add(file.relativePath));
      template = {
        id: known.templateId || templateIdFor(group.sourceFolder),
        title: known.title || `${group.categoryLabel} · ${path.posix.basename(group.sourceFolder)}`,
        category: group.category,
        categoryLabel: group.categoryLabel,
        description: known.description || `来自 ${group.sourceFolder}`,
        cover: "",
        pages: [],
        materials: [],
        materialSourceFiles: [],
        sourceFolder: group.sourceFolder,
        sourceFiles: [...existingSourceFiles]
      };
      templates.push(template);
      skippedImages += baselineFiles.length;
    }
    if (!template) {
      template = {
        id: templateIdFor(group.sourceFolder),
        title: `${group.categoryLabel} · ${path.posix.basename(group.sourceFolder)}`,
        category: group.category,
        categoryLabel: group.categoryLabel,
        description: `来自 ${group.sourceFolder}`,
        cover: "",
        pages: [],
        materials: [],
        materialSourceFiles: [],
        sourceFolder: group.sourceFolder,
        sourceFiles: []
      };
      templates.push(template);
      addedTemplates += 1;
    }

    const pages = Array.isArray(template.pages) ? template.pages : [];
    const importedDirectory = path.join(assetsDir, "imported", template.id);
    for (const file of group.files) {
      if (existingSourceFiles.has(file.relativePath)) {
        skippedImages += template.sourceFiles?.includes(file.relativePath) ? 0 : 1;
        continue;
      }
      const extension = path.extname(file.fileName).toLowerCase();
      const assetName = `${String(pages.length + 1).padStart(3, "0")}${extension}`;
      await fs.mkdir(importedDirectory, { recursive: true });
      await fs.copyFile(file.absolutePath, path.join(importedDirectory, assetName));
      const url = `/assets/template-apply/imported/${encodeURIComponent(template.id)}/${assetName}`;
      pages.push(url);
      existingSourceFiles.add(file.relativePath);
      addedImages += 1;
    }
    template.pages = pages;
    template.cover = template.cover || pages[0] || "";
    template.sourceFiles = [...existingSourceFiles];
    const materials = Array.isArray(template.materials) ? template.materials : [];
    const importedMaterialsDirectory = path.join(importedDirectory, MATERIALS_DIRECTORY);
    for (const file of group.materials || []) {
      if (existingMaterialSourceFiles.has(file.relativePath)) continue;
      const extension = path.extname(file.fileName).toLowerCase();
      const assetName = `${String(materials.length + 1).padStart(3, "0")}${extension}`;
      await fs.mkdir(importedMaterialsDirectory, { recursive: true });
      await fs.copyFile(file.absolutePath, path.join(importedMaterialsDirectory, assetName));
      materials.push({
        url: `/assets/template-apply/imported/${encodeURIComponent(template.id)}/${encodeURIComponent(MATERIALS_DIRECTORY)}/${assetName}`,
        sourceFile: file.relativePath
      });
      existingMaterialSourceFiles.add(file.relativePath);
      addedMaterials += 1;
    }
    template.materials = materials;
    template.materialSourceFiles = [...existingMaterialSourceFiles];
  }

  await writeManifest({ templates }, assetsDir);
  return {
    addedImages,
    addedMaterials,
    addedTemplates,
    skippedImages,
    templates: templates.map(publicTemplate)
  };
}

async function listTemplateApplyLibrary({ assetsDir = DEFAULT_ASSETS_DIR } = {}) {
  const manifest = await readManifest(assetsDir);
  return { templates: manifest.templates.map(publicTemplate) };
}

module.exports = {
  DEFAULT_ASSETS_DIR,
  DEFAULT_SOURCE_DIR,
  KNOWN_TEMPLATE_SOURCES,
  listTemplateApplyLibrary,
  refreshTemplateApplyLibrary,
  scanSource
};
