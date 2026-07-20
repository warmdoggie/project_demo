async function suggestCopies({ claims = [] }) {
  return {
    items: claims.map((claim) => ({
      claimId: claim.claimId,
      copyId: `copy_${claim.claimId}_01`,
      text: "DISCOVER THE DETAILS"
    })),
    meta: { provider: "mock", requestedModel: "mock", resolvedModel: "mock", providerLatencyMs: 0 }
  };
}

module.exports = { suggestCopies };
