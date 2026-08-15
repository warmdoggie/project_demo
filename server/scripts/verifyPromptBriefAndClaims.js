const { normalizePromptBrief } = require("../services/promptBriefNormalizer");
const { approvedCopyMap, approvedCopyMeaningMap, createClaimRegistry, reviewClaims } = require("../services/promptClaimRegistry");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const brief = normalizePromptBrief({
  platform: "TEMU",
  category: "cosmetics",
  appearanceText: "透明波浪瓶身",
  claims: ["水润光泽", "水润光泽"],
  visualStyle: "暖桃色、干净、高级",
  preserve: ["Logo"],
  forbid: ["额外商品"]
});
expect(brief.claimCandidates.length === 1, "Brief de-duplicates claims");
expect(brief.appearanceText === "透明波浪瓶身", "Brief preserves user appearance text");

const claims = createClaimRegistry(brief.claimCandidates);
expect(claims[0].status === "pending", "New claims start pending");

const reviewed = reviewClaims(claims, {
  verifiedClaimIds: [claims[0].claimId],
  approvedCopies: [{ claimId: claims[0].claimId, copyId: "copy_001", text: "GLASS-LIKE SHINE" }]
});
expect(reviewed[0].status === "approved", "Approved copy advances claim state");
expect(approvedCopyMap(reviewed).copy_001 === "GLASS-LIKE SHINE", "Approved copy is addressable by id");
expect(approvedCopyMeaningMap(reviewed).copy_001 === reviewed[0].value, "Chinese source claim becomes review meaning without an embedded UI label");
expect(!approvedCopyMeaningMap(reviewed).copy_001.includes("审核释义"), "Copy meaning contains review content only");

const englishClaims = createClaimRegistry(["clinically proven"]);
const englishReviewed = reviewClaims(englishClaims, {
  verifiedClaimIds: [englishClaims[0].claimId],
  approvedCopies: [{ claimId: englishClaims[0].claimId, copyId: "copy_english", text: "CLINICALLY PROVEN" }]
});
expect(approvedCopyMeaningMap(englishReviewed).copy_english === "该英文文案对应已核验卖点，暂无中文释义，请人工复核。", "English-only source claim receives an honest Chinese review state");
expect(!approvedCopyMeaningMap(englishReviewed).copy_english.includes("clinically proven"), "English source claim is never displayed under the Chinese meaning label");

let rejected = false;
try {
  reviewClaims(claims, { approvedCopies: [{ claimId: claims[0].claimId, copyId: "copy_bad", text: "UNVERIFIED" }] });
} catch (error) {
  rejected = error.code === "VALIDATION_ERROR";
}
expect(rejected, "Unverified claims cannot receive approved copy");
expect(reviewClaims(claims, { verifiedClaimIds: [claims[0].claimId] })[0].status === "verified", "Verified claim may remain without copy");

console.log(JSON.stringify({ ok: true, cases: 9 }, null, 2));
