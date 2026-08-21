function normalized(value) {
  return String(value || "").normalize("NFKC").trim().toLowerCase();
}

function compact(value) {
  return normalized(value).replace(/[^\p{L}\p{N}]+/gu, "");
}

function tokens(value) {
  return normalized(value).match(/[\p{L}\p{N}]+/gu) || [];
}

function reusesVisualIdentityText(copyValue, anchors = []) {
  const copyCompact = compact(copyValue);
  const copyTokens = tokens(copyValue);
  if (!copyCompact) return false;
  return anchors.some((anchor) => {
    const anchorCompact = compact(anchor);
    if (anchorCompact.length < 2) return false;
    const anchorTokens = tokens(anchor);
    if (copyCompact === anchorCompact) return true;
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(String(anchor))) {
      return copyCompact.includes(anchorCompact);
    }
    return anchorTokens.length > 0 && anchorTokens.length <= copyTokens.length
      && copyTokens.some((_, index) => anchorTokens.every((token, offset) => copyTokens[index + offset] === token));
  });
}

module.exports = { reusesVisualIdentityText };
