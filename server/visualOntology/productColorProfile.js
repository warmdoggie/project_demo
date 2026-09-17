const sharp = require("sharp");

/**
 * What colour is the product actually, read from the product photo.
 *
 * Why this exists: L1 invents the suite palette from the style brief, and that is correct — the palette
 * is the *scene*. But nothing anywhere knew what colour the product itself is, so the image prompt
 * described a product whose colour was a guess. On the 2026-09-14 run the invented palette was
 * pumpkin orange / deep plum / bone white / toxic green while the actual product was deep rose: the
 * product's own colour appeared nowhere, and the generated image redrew the product accordingly.
 *
 * The fix is not to push the product's colour into the palette — the brief's palette is what the user
 * asked for. It is to give the product its own colour, as a product fact, so the two live in separate
 * slots: scene palette free, product colour anchored.
 *
 * ## Why the background has to be removed first
 *
 * Product photos are mostly backdrop. The reference used here is 55% near-white — a naive dominant-colour
 * pass returns the backdrop and calls it the product. So the border ring is sampled to estimate the
 * backdrop, pixels near it are discarded, and only what is left gets clustered.
 *
 * This is deliberately not a segmentation model. It cannot tell a label from a tube, and on a photo
 * where the product is genuinely near the backdrop colour it will under-report. What it can do is answer
 * "which colours does this product actually have" well enough to stop the prompt guessing.
 */

const SAMPLE_EDGE = 96;
/** Border ring width as a share of the sampled edge — the part of a product photo that is backdrop. */
const BORDER_SHARE = 0.08;
/** RGB distance within which a pixel counts as backdrop rather than product. */
const BACKGROUND_TOLERANCE = 58;
/** Quantisation step per channel. 32 keeps near-identical shades together without merging the family. */
const QUANT_STEP = 32;
const MAX_COLOURS = 4;
/** Below this share a cluster is an outlier, not a colour of the product. */
const MIN_SHARE = 0.04;
/**
 * Clusters closer than this are the same colour measured twice, not two colours of the product.
 *
 * Without it the fact reads "rose #a95c69, rose #aa4f59, rose #b16672, rose #c76f79" — four entries
 * that are one colour with lighting variation across it. That tells the image model nothing it can act
 * on and crowds out the second colour when the product genuinely has two.
 */
const MERGE_DISTANCE = 30;

function toHex(rgb) {
  return `#${rgb.map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0")).join("")}`;
}

function distance(a, b) {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * A readable name for the colour, so the prompt gets a word as well as a value.
 *
 * The vocabulary is aimed at cosmetics, where the difference between "red" and "dusty rose" is the
 * difference between a wrong product and a right one. So the red-to-magenta arc is split finer than the
 * rest of the wheel, and a muted qualifier is applied when the colour is desaturated — a rose lip glaze
 * and a post-box red both land near 350° and must not read the same.
 */
function describeColour(rgb) {
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2 / 255;
  const saturation = max === min
    ? 0
    : (max - min) / (lightness > 0.5 ? 2 * 255 - max - min : max + min);

  if (saturation < 0.12) {
    if (lightness > 0.85) return "near-white";
    if (lightness > 0.62) return "light grey";
    if (lightness > 0.35) return "mid grey";
    return "near-black";
  }

  const hue = max === r
    ? ((g - b) / (max - min) + (g < b ? 6 : 0)) * 60
    : max === g
      ? ((b - r) / (max - min) + 2) * 60
      : ((r - g) / (max - min) + 4) * 60;

  // A very light coloured tone is named by its temperature, not by its hue family. #F2EDE4 is a warm
  // off-white; calling it a pale terracotta because its hue lands at 39° would send the prompt looking
  // for a clay tone that is not there.
  if (lightness > 0.85) {
    if (hue >= 20 && hue < 90) return "warm off-white";
    if (hue >= 180 && hue < 300) return "cool off-white";
    return "off-white";
  }

  // The red-to-magenta arc is where cosmetics live, so it gets its own rule: anything in it that is not
  // strongly saturated is a rose, not a red. A rose lip glaze and a post-box red both sit near 350°, and
  // at a 0.42 cut the same family came back as "rose #aa5b67, red #c7737d" — two names for one colour.
  const roseArc = hue >= 330 || hue < 8;
  if (roseArc) {
    const family = saturation < 0.55 ? "rose" : "red";
    const depth = lightness > 0.78 ? "pale " : lightness > 0.45 ? "" : lightness > 0.25 ? "deep " : "near-black ";
    return `${depth}${family}`.trim();
  }

  const muted = saturation < 0.42;
  let family;
  if (hue < 20) family = "vermilion";
  else if (hue < 45) family = muted ? "terracotta" : "orange";
  else if (hue < 70) family = "gold";
  else if (hue < 165) family = "green";
  else if (hue < 200) family = "teal";
  else if (hue < 250) family = "blue";
  else if (hue < 300) family = "violet";
  else family = muted ? "berry" : "magenta";

  const depth = lightness > 0.78 ? "pale " : lightness > 0.45 ? "" : lightness > 0.25 ? "deep " : "near-black ";
  return `${depth}${family}`.trim();
}

/**
 * Can this photo actually be trusted for the product's colour?
 *
 * The first version of this module did not ask. It returned the dominant colours of whatever it was
 * given and the caller had no way to know whether they meant anything — which quietly assumed that every
 * product photo is a well-lit SKU shot with the product filling the frame. It is not. A lifestyle photo
 * with the product small and off-centre, a glossy silver tube, a shot whose product is nearly the same
 * tone as its backdrop — all of them produce a confident-looking list of hex values that describe
 * something other than the product's colour.
 *
 * So the profile carries a verdict and the reason for it. `low` is not a failure state: it means the
 * honest answer is "this photo cannot tell us", and the caller must ask for the colour instead of
 * asserting a guess. Reporting a colour we cannot support is worse than reporting none.
 */
const MIN_PRODUCT_COVERAGE = 0.15;
const MIN_DOMINANT_SHARE = 0.35;
const MIN_BACKDROP_SEPARATION = 60;
const MIN_USEFUL_SATURATION = 0.12;

function assessColourConfidence({ colours, background, coverage }) {
  const reasons = [];
  const sampled = Math.max(1, coverage.sampled);
  const productCoverage = coverage.productConsidered / sampled;

  if (!colours.length) {
    return {
      level: "low",
      reasons: ["抠掉背景后没有剩下任何颜色簇，这张图给不出产品颜色"],
      signals: {
        productCoverage: Number((coverage.productConsidered / sampled).toFixed(3)),
        dominantShare: 0,
        backdropSeparation: null,
        saturation: null
      }
    };
  }

  const dominant = colours[0];
  const dominantShare = dominant.share;
  const separation = background ? distance(background.rgb, dominant.rgb) : 255;

  const max = Math.max(...dominant.rgb);
  const min = Math.min(...dominant.rgb);
  const lightness = (max + min) / 2 / 255;
  const saturation = max === min ? 0 : (max - min) / (lightness > 0.5 ? 2 * 255 - max - min : max + min);

  if (productCoverage < MIN_PRODUCT_COVERAGE) {
    reasons.push(`产品只占画面 ${(productCoverage * 100).toFixed(1)}%（低于 ${(MIN_PRODUCT_COVERAGE * 100).toFixed(0)}%），可能是一张场景图或远拍图，剩下的像素不足以代表产品`);
  }
  if (dominantShare < MIN_DOMINANT_SHARE) {
    reasons.push(`没有明显主色（最大一簇只占产品区 ${(dominantShare * 100).toFixed(0)}%），颜色过于分散，可能抠得不干净或产品本身花哨`);
  }
  if (separation < MIN_BACKDROP_SEPARATION) {
    reasons.push(`产品色与背景色只差 ${Math.round(separation)}，可能是浅色/金属/半透产品，也可能是没分干净`);
  }
  if (saturation < MIN_USEFUL_SATURATION) {
    reasons.push(`产品几乎没有色彩饱和度（${saturation.toFixed(2)}），是灰/银/白一类，自动取色给不出有意义的内料颜色`);
  }

  const level = reasons.length === 0 ? "high" : reasons.length === 1 && productCoverage >= MIN_PRODUCT_COVERAGE ? "medium" : "low";
  return {
    level,
    reasons,
    signals: {
      productCoverage: Number(productCoverage.toFixed(3)),
      dominantShare,
      backdropSeparation: Math.round(separation),
      saturation: Number(saturation.toFixed(3))
    }
  };
}

/**
 * Collapse clusters that are one colour seen under slightly different light.
 *
 * Largest first, so the surviving entry keeps the dominant shade's position and the loser's weight is
 * added to it rather than being dropped.
 */
function mergeSimilar(colours) {
  const merged = [];
  colours.forEach((colour) => {
    const near = merged.find((entry) => distance(entry.rgb, colour.rgb) <= MERGE_DISTANCE);
    if (!near) {
      merged.push({ rgb: [...colour.rgb], count: colour.count });
      return;
    }
    const total = near.count + colour.count;
    near.rgb = near.rgb.map((value, index) => Math.round((value * near.count + colour.rgb[index] * colour.count) / total));
    near.count = total;
  });
  return merged;
}

/**
 * Read the product's own colours out of a photo.
 *
 * @param {object} input  `{ imagePath }` or `{ buffer }`
 * @returns {Promise<{background: object|null, colours: Array<{hex,rgb,share,name}>, method: string}>}
 */
async function buildProductColorProfile(input = {}) {
  const source = input.buffer
    ? sharp(input.buffer)
    : input.imagePath
      ? sharp(input.imagePath)
      : null;
  if (!source) throw new Error("buildProductColorProfile needs an imagePath or a buffer");

  const { data, info } = await source
    .resize(SAMPLE_EDGE, SAMPLE_EDGE, { fit: "inside" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const channels = info.channels;
  const at = (x, y) => {
    const offset = (y * width + x) * channels;
    return [data[offset], data[offset + 1], data[offset + 2]];
  };

  // The border ring is the best available guess at "what is backdrop here".
  const ring = Math.max(1, Math.round(Math.min(width, height) * BORDER_SHARE));
  const borderPixels = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x < ring || y < ring || x >= width - ring || y >= height - ring) borderPixels.push(at(x, y));
    }
  }
  const background = borderPixels.length
    ? [
      median(borderPixels.map((pixel) => pixel[0])),
      median(borderPixels.map((pixel) => pixel[1])),
      median(borderPixels.map((pixel) => pixel[2]))
    ]
    : null;

  const buckets = new Map();
  let considered = 0;
  let backdropPixels = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = at(x, y);
      if (background && distance(pixel, background) <= BACKGROUND_TOLERANCE) {
        backdropPixels += 1;
        continue;
      }
      considered += 1;
      const key = pixel.map((value) => Math.floor(value / QUANT_STEP)).join("-");
      const bucket = buckets.get(key) || { count: 0, sum: [0, 0, 0] };
      bucket.count += 1;
      bucket.sum = bucket.sum.map((total, index) => total + pixel[index]);
      buckets.set(key, bucket);
    }
  }

  const colours = mergeSimilar(
    [...buckets.values()]
      .map((bucket) => {
        const rgb = bucket.sum.map((total) => Math.round(total / bucket.count));
        return { rgb, count: bucket.count };
      })
      .sort((a, b) => b.count - a.count)
  )
    .filter((colour) => colour.count / Math.max(1, considered) >= MIN_SHARE)
    .sort((a, b) => b.count - a.count)
    .slice(0, MAX_COLOURS)
    .map((colour) => ({
      hex: toHex(colour.rgb),
      rgb: colour.rgb,
      name: describeColour(colour.rgb),
      share: Number((colour.count / Math.max(1, considered)).toFixed(3))
    }));

  const confidence = assessColourConfidence({
    colours,
    background: background ? { hex: toHex(background), rgb: background } : null,
    coverage: { sampled: width * height, backdropDiscarded: backdropPixels, productConsidered: considered }
  });

  return {
    background: background ? { hex: toHex(background), rgb: background } : null,
    colours,
    confidence,
    method: `border-ring backdrop estimate (tolerance ${BACKGROUND_TOLERANCE}), merge within ${MERGE_DISTANCE}, ${SAMPLE_EDGE}px sample, quantised to ${QUANT_STEP}, min share ${MIN_SHARE}`,
    coverage: {
      sampled: width * height,
      backdropDiscarded: backdropPixels,
      productConsidered: considered
    }
  };
}

/**
 * One product fact that carries the product's own colour, in the shape the compiler already renders.
 *
 * The wording matters: it says the colour comes from the attached photo and must be reproduced, without
 * claiming to know which part of the product each colour belongs to — the profile cannot tell a cap
 * from a tube, and saying it can would be a guess dressed as a fact.
 *
 * Returns null when the photo cannot support the claim. A low-confidence profile means the honest
 * answer is "we do not know this product's colour", and the caller must ask the user rather than have
 * the prompt assert a colour read off a backdrop or a highlight.
 */
function productColourFactFromProfile(profile) {
  if (!profile || !Array.isArray(profile.colours) || !profile.colours.length) return null;
  if (profile.confidence && profile.confidence.level === "low") return null;
  const described = profile.colours.map((colour) => `${colour.name} ${colour.hex}`).join(", ");
  return {
    type: "product_colour",
    value: `the product's own colours as photographed are ${described}; reproduce them exactly as they appear in the attached photo`,
    lockLevel: "exact",
    source: "measured_from_reference_photo",
    confidence: profile.confidence ? profile.confidence.level : "unknown"
  };
}

module.exports = {
  BACKGROUND_TOLERANCE,
  MIN_PRODUCT_COVERAGE,
  assessColourConfidence,
  buildProductColorProfile,
  describeColour,
  productColourFactFromProfile
};
