const fs = require("fs");
const path = require("path");
const { TextDecoder } = require("util");

const rootDir = path.resolve(__dirname, "..", "..");
const textExtensions = new Set([
  ".css",
  ".html",
  ".js",
  ".json",
  ".md",
  ".mjs",
  ".cjs",
  ".txt",
  ".yml",
  ".yaml"
]);
const ignoredDirs = new Set([
  ".git",
  ".agents",
  ".pytest_cache",
  ".venv",
  "__pycache__",
  "node_modules"
]);
const ignoredFiles = new Set([
  "package-lock.json"
]);
const mojibakeFragments = [
  "\uFFFD",
  "\u00C3",
  "\u00C2",
  "\u951B",
  "\u6D93",
  "\u95C6",
  "\u7E14",
  "\u6FC2",
  "\u935A",
  "\u9286",
  "\u9225",
  "\u7AF4"
];

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!ignoredDirs.has(entry.name)) {
        walk(path.join(dir, entry.name), files);
      }
      continue;
    }

    if (!entry.isFile()) continue;

    const filePath = path.join(dir, entry.name);
    const relativePath = path.relative(rootDir, filePath).replaceAll("\\", "/");
    if (ignoredFiles.has(relativePath) || ignoredFiles.has(entry.name)) continue;
    if (textExtensions.has(path.extname(entry.name).toLowerCase())) {
      files.push(filePath);
    }
  }

  return files;
}

function lineForIndex(text, index) {
  return text.slice(0, index).split(/\r\n|\r|\n/).length;
}

function checkFile(filePath) {
  const buffer = fs.readFileSync(filePath);
  const relativePath = path.relative(rootDir, filePath).replaceAll("\\", "/");
  let text;

  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch (error) {
    return [{
      file: relativePath,
      message: "invalid UTF-8 byte sequence"
    }];
  }

  const errors = [];
  for (const fragment of mojibakeFragments) {
    const index = text.indexOf(fragment);
    if (index !== -1) {
      errors.push({
        file: relativePath,
        line: lineForIndex(text, index),
        message: `suspicious mojibake fragment "${fragment}"`
      });
    }
  }

  return errors;
}

function main() {
  const errors = walk(rootDir).flatMap(checkFile);

  if (errors.length) {
    console.error("Encoding check failed:");
    for (const error of errors) {
      const location = error.line ? `${error.file}:${error.line}` : error.file;
      console.error(`- ${location} ${error.message}`);
    }
    process.exit(1);
  }

  console.log("Encoding check passed.");
}

main();
