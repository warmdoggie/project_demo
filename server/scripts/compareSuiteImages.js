const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

/**
 * Objective comparison of generated suite images.
 *
 * This does not judge whether an image is good, and it never replaces looking at them. What it does is
 * measure the two things a suite has to get right — and they need **two different metrics, because they
 * are two different questions**:
 *
 * - **Colour agreement** (small distance is good). A suite should share a palette, so its images sit
 *   close together in colour. Reading a small colour distance as "these look too similar" is a mistake:
 *   it is measuring the thing that makes a set look like a set.
 * - **Composition difference** (large distance is good). A suite must not repeat one arrangement six
 *   times. Measured as a 3x3 grid of relative regional brightness — a cheap layout fingerprint that
 *   captures where the visual weight sits.
 *
 * Both are reported against the brand's own reference images, because the useful question is not "is
 * this number big" but "is this number inside the range the brand's own images occupy".
 *
 * Usage: node server/scripts/compareSuiteImages.js <image...> [reference-dir]
 */

function isImage(file) {
  return /\.(jpe?g|png|webp)$/i.test(file);
}

async function profile(file) {
  const { data, info } = await sharp(file).resize(48, 48, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const channels = info.channels;
  const pixels = info.width * info.height;
  let r = 0;
  let g = 0;
  let b = 0;
  const luma = [];
  const grid = Array.from({ length: 9 }, () => ({ sum: 0, count: 0 }));
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const offset = (y * info.width + x) * channels;
      r += data[offset];
      g += data[offset + 1];
      b += data[offset + 2];
      const value = 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];
      luma.push(value);
      const cell = Math.floor(y / (info.height / 3)) * 3 + Math.floor(x / (info.width / 3));
      grid[cell].sum += value;
      grid[cell].count += 1;
    }
  }
  const meanLuma = luma.reduce((sum, value) => sum + value, 0) / pixels;
  const regionMeans = grid.map((cell) => cell.sum / cell.count);
  const regionMean = regionMeans.reduce((sum, value) => sum + value, 0) / 9;
  return {
    label: path.basename(file),
    colour: [Math.round(r / pixels), Math.round(g / pixels), Math.round(b / pixels)],
    luma: Math.round(meanLuma),
    contrast: Math.round(Math.sqrt(luma.reduce((sum, value) => sum + (value - meanLuma) ** 2, 0) / pixels)),
    // Relative to its own mean, so the fingerprint describes arrangement rather than exposure.
    layout: regionMeans.map((value) => Number((value - regionMean).toFixed(1)))
  };
}

function colourDistance(left, right) {
  return Math.round(Math.sqrt(
    (left.colour[0] - right.colour[0]) ** 2 + (left.colour[1] - right.colour[1]) ** 2 + (left.colour[2] - right.colour[2]) ** 2
  ));
}

function layoutDistance(left, right) {
  return Number((left.layout.reduce((sum, value, index) => sum + Math.abs(value - right.layout[index]), 0) / 9).toFixed(1));
}

function quantile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

/** Every unordered pair, with both distances. */
function pairs(items) {
  const rows = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      rows.push({
        pair: `${items[i].label} ↔ ${items[j].label}`,
        colour: colourDistance(items[i], items[j]),
        layout: layoutDistance(items[i], items[j])
      });
    }
  }
  return rows;
}

function summarise(rows, key) {
  const values = rows.map((row) => row[key]);
  return `最小 ${quantile(values, 0)} / 中位 ${quantile(values, 0.5)} / 最大 ${quantile(values, 1)}`;
}

async function loadAll(files) {
  const items = [];
  for (const file of files) items.push(await profile(file));
  return items;
}

(async () => {
  const args = process.argv.slice(2);
  const referenceDir = args.find((item) => fs.existsSync(item) && fs.statSync(item).isDirectory());
  const imageArgs = args.filter((item) => item !== referenceDir);
  if (!imageArgs.length) {
    console.log("Usage: node server/scripts/compareSuiteImages.js <image...> [reference-dir]");
    process.exitCode = 1;
    return;
  }

  const profiles = await loadAll(imageArgs);

  console.log("=== 逐张统计 ===");
  console.log("图                     RGB 均值              明度  反差   3x3 构图指纹（相对亮度，正=偏亮）");
  profiles.forEach((item) => {
    const colour = String(item.colour.join(",")).padEnd(18);
    const layout = item.layout.map((value) => String(value).padStart(6)).join("");
    console.log(`  ${item.label.padEnd(20)} ${colour} ${String(item.luma).padStart(4)}  ${String(item.contrast).padStart(4)}   ${layout}`);
  });

  let suitePairs = [];
  if (profiles.length >= 2) {
    suitePairs = pairs(profiles);
    console.log(`\n=== 这一套内部：${profiles.length} 张两两成对（${suitePairs.length} 对）===`);
    console.log(`  色调距离（小 = 像一套）: ${summarise(suitePairs, "colour")}`);
    console.log(`  构图距离（大 = 各不同）: ${summarise(suitePairs, "layout")}`);
    const closest = [...suitePairs].sort((a, b) => a.layout - b.layout);
    console.log(`  最容易撞版式的三对: ${closest.slice(0, 3).map((row) => `${row.pair}=${row.layout}`).join("  ")}`);
    const closestColour = [...suitePairs].sort((a, b) => b.colour - a.colour);
    console.log(`  色调最不一致的三对: ${closestColour.slice(0, 3).map((row) => `${row.pair}=${row.colour}`).join("  ")}`);
  }

  if (!referenceDir) return;
  const referenceFiles = fs.readdirSync(referenceDir).filter(isImage).map((name) => path.join(referenceDir, name));
  const references = await loadAll(referenceFiles);
  if (references.length < 2) return;

  // A baseline is only a baseline if it is the same brand, category and period as what is being judged.
  // The four images in designer-references were unrelated to the product, and every "within baseline"
  // verdict this tool gave was measured against them — a number with no meaning, delivered confidently.
  // So the tool now refuses to state a verdict without a manifest declaring what the set is.
  const manifestPath = path.join(referenceDir, "MANIFEST.json");
  if (!fs.existsSync(manifestPath)) {
    console.log(`\n=== 基线：${referenceDir} ===`);
    console.log("  ⚠️ 该目录没有 MANIFEST.json，因此不做任何「在基线内 / 超出基线」的判断。");
    console.log("  这组图的数值仅供参考——无法确认它们与本次套图是同一品牌、同一品类、同一时期。");
    console.log("  要启用判断，请在该目录放入 MANIFEST.json，写明：");
    console.log('  { "what": "这组图是什么", "sameBrandAs": "用于判断哪条产品线", "period": "拍摄时间", "vouchedBy": "谁确认过" }');
    console.log("  另外请只放与本次套图同源、且经过确认的图；无关图会把基线整体带偏。");
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  console.log(`\n=== 基线：${referenceDir} ===`);
  console.log(`  what: ${manifest.what} | sameBrandAs: ${manifest.sameBrandAs} | period: ${manifest.period} | vouchedBy: ${manifest.vouchedBy}`);

  const referencePairs = pairs(references);
  console.log(`\n=== 品牌自己的 ${references.length} 张参考图：这就是「一套」的实测基线 ===`);
  console.log(`  色调距离: ${summarise(referencePairs, "colour")}`);
  console.log(`  构图距离: ${summarise(referencePairs, "layout")}`);

  const colourMax = quantile(referencePairs.map((row) => row.colour), 1);
  const layoutMin = quantile(referencePairs.map((row) => row.layout), 0);
  console.log("\n  每张生成图到最近的参考图（色调）:");
  profiles.forEach((item) => {
    const ranked = references
      .map((reference) => ({ label: reference.label, colour: colourDistance(item, reference) }))
      .sort((a, b) => a.colour - b.colour);
    console.log(`    ${item.label.padEnd(20)} 最近 ${ranked[0].label} = ${ranked[0].colour} → ${ranked[0].colour <= colourMax ? "在基线内" : "超出基线"}`);
  });

  if (suitePairs.length) {
    const loosest = quantile(suitePairs.map((row) => row.colour), 1);
    const tightest = quantile(suitePairs.map((row) => row.layout), 0);
    console.log("\n  判断:");
    console.log(`    色调一致性：这一套最不一致的一对 ${loosest} vs 基线最大 ${colourMax} → ${loosest <= colourMax ? "落在品牌自己的散布内" : "比品牌自己的图差得更开"}`);
    console.log(`    构图差异：这一套最接近的一对 ${tightest} vs 基线最小 ${layoutMin} → ${tightest >= layoutMin ? "达到基线，没有两张撞同一版式" : "有版式过于接近的一对"}`);
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
