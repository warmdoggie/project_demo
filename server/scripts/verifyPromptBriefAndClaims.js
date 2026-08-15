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
expect(approvedCopyMeaningMap(reviewed).copy_001 === `审核释义：${reviewed[0].value}`, "Approved copy meaning is an explicit review annotation");
expect(approvedCopyMeaningMap(reviewed).copy_001 !== reviewed[0].value, "Approved copy meaning metadata is distinct from the runtime claim fact");

let rejected = false;
try {
  reviewClaims(claims, { approvedCopies: [{ claimId: claims[0].claimId, copyId: "copy_bad", text: "UNVERIFIED" }] });
} catch (error) {
  rejected = error.code === "VALIDATION_ERROR";
}
expect(rejected, "Unverified claims cannot receive approved copy");
expect(reviewClaims(claims, { verifiedClaimIds: [claims[0].claimId] })[0].status === "verified", "Verified claim may remain without copy");

console.log(JSON.stringify({ ok: true, cases: 7 }, null, 2));
