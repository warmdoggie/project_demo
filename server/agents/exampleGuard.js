/**
 * Example-reuse guard.
 *
 * A filled contract example is necessary — an all-placeholder example teaches a model to answer
 * nothing, which is how the visual annotation contract first returned 66 empty entries per image. But a
 * filled example teaches the *opposite* failure, and it is worse because it is invisible: the model
 * returns the example's own content and every downstream check passes.
 *
 * That is not hypothetical. The suite style contract came back with all twelve fields at 100% word
 * overlap with its example and all four background members copied verbatim — which is where the
 * ever-present acrylic surface and makeup brushes in the generated images came from. The two slots that
 * had an example were copied; the four slots that did not were the only ones genuinely reasoned about.
 *
 * So contamination is treated as a **repairable validation error** rather than a subtle quality issue:
 * the contract runner already knows how to send a failure back for another attempt, and "you copied the
 * example, answer for this brief instead" is exactly the kind of instruction a repair pass can act on.
 */

/** Fields shorter than this carry too few words for an overlap ratio to mean anything. */
const MIN_SIGNIFICANT_WORDS = 4;
/** At or above this share of the example's own words, a value is treated as copied. */
const CONTAMINATION_THRESHOLD = 0.8;

/**
 * The repair instruction must not contradict the reason for the failure.
 *
 * All three contract-carrying agents used to append "keep the wording you already chose" (or "keep the
 * copy you already wrote"). When the failure IS the wording, that sentence orders the repair pass to
 * preserve the very value that was just rejected, so this class of failure could never be repaired —
 * which is why two of the three live runs on 2026-09-12 failed on `typography.alignment` both times.
 *
 * This text is correct for both failure classes without branching on the code: the repair pass is told
 * to rewrite a value rejected for example reuse, and to fill one that was missing or out of range.
 */
const REPAIR_INSTRUCTION = [
  "Repair the JSON structure and fill only what failed validation.",
  "If a value was rejected for repeating the example's wording, you must rewrite that value from the brief in front of you; never keep it.",
  "If a value was missing, empty, or out of range, write it from the brief.",
  "Do not carry over any wording you cannot justify from the brief."
].join(" ");

function significantWords(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 3 || /[\u4e00-\u9fff]/.test(word));
}

/** Share of the example's words that also appear in the candidate. */
function overlapRatio(exampleValue, candidateValue) {
  const exampleWords = new Set(significantWords(exampleValue));
  const candidateWords = significantWords(candidateValue);
  if (!exampleWords.size || !candidateWords.length) return 0;
  return candidateWords.filter((word) => exampleWords.has(word)).length / candidateWords.length;
}

/**
 * Collect the paths where an answer reproduces its example.
 *
 * @param {object} output     the answered record
 * @param {object} example    the example it was given
 * @param {string[]} paths    dotted paths to compare, in parallel in both objects
 */
function findExampleReuse(output, example, paths) {
  const reused = [];
  paths.forEach((path) => {
    const exampleValue = readPath(example, path);
    const candidateValue = readPath(output, path);
    if (Array.isArray(exampleValue) && Array.isArray(candidateValue)) {
      const length = Math.min(exampleValue.length, candidateValue.length);
      for (let index = 0; index < length; index += 1) {
        const ratio = overlapRatio(exampleValue[index], candidateValue[index]);
        if (significantWords(exampleValue[index]).length >= MIN_SIGNIFICANT_WORDS && ratio >= CONTAMINATION_THRESHOLD) {
          reused.push({ path: `${path}[${index}]`, ratio: Math.round(ratio * 100) });
        }
      }
      return;
    }
    if (typeof exampleValue !== "string" && typeof exampleValue !== "number") return;
    const ratio = overlapRatio(exampleValue, candidateValue);
    if (significantWords(exampleValue).length >= MIN_SIGNIFICANT_WORDS && ratio >= CONTAMINATION_THRESHOLD) {
      reused.push({ path, ratio: Math.round(ratio * 100) });
    }
  });
  return reused;
}

function readPath(source, path) {
  return String(path).split(".").reduce((value, key) => (value === undefined || value === null ? undefined : value[key]), source);
}

/**
 * Throw a repairable error when an answer is largely the example rather than a response to the brief.
 *
 * @param {object} fail  the module's own `fail`-style helper: `(code, message, details) => never`
 */
function assertNoExampleReuse({ output, example, paths, fail, label, threshold = CONTAMINATION_THRESHOLD }) {
  const reused = findExampleReuse(output, example, paths).filter((entry) => entry.ratio >= threshold * 100);
  if (!reused.length) return;
  fail(
    "CONTRACT_EXAMPLE_REUSED",
    `${label} 有 ${reused.length} 处直接照抄了示例（${reused.map((entry) => `${entry.path} ${entry.ratio}%`).join("、")}）。示例只示范结构与详细程度，其内容属于另一个完全不同的商品与需求，必须按本次需求重新写。`,
    { paths: reused.map((entry) => entry.path), label }
  );
}

module.exports = {
  CONTAMINATION_THRESHOLD,
  MIN_SIGNIFICANT_WORDS,
  REPAIR_INSTRUCTION,
  assertNoExampleReuse,
  findExampleReuse,
  overlapRatio,
  significantWords
};
