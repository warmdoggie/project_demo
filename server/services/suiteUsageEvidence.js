function buildUsageEvidence(productAssetIds, referenceAssetIds, stepReferenceAssetIds = []) {
  const evidence = {
    allowSteps: stepReferenceAssetIds.length > 0,
    stepReferenceAssetIds: [...stepReferenceAssetIds],
    referenceImageNumbers: stepReferenceAssetIds.map((id) => productAssetIds.length + referenceAssetIds.indexOf(id) + 1)
  };
  return { ...evidence, policy: usageEvidencePolicy(evidence) };
}

function usageEvidencePolicy(evidence) {
  if (!evidence) return "";
  const boundary = "Product fidelity is mandatory. Never invent connections or unsupported detached/reassembled product states; never redesign parts. Product identity photos alone define the current product's structure; claims and style references are not evidence of assembly or operation.";
  return evidence.allowSteps
    ? `${boundary} User-designated step reference images ${evidence.referenceImageNumbers.join(", ")} may support only the actions and order they explicitly demonstrate. Do not copy another product's anatomy or extrapolate missing steps, hidden parts or unsupported angles. Omit any unsupported action.`
    : `${boundary} No user-designated step reference was supplied. Do not invent an application procedure, numbered steps, before/during/after sequence or a multi-panel tutorial. For usage_scene, show the product in a supplied photographed state with descriptive copy. Parts already shown separated in an identity photo may be displayed in that same static state; this does not authorize a new detachment action, connection or rearrangement. A clear product display is sufficient. Do not require contact or a demonstration just to fill this slot. Fidelity takes priority over slot variety and information density.`;
}

function applyUsageEvidence(cards, evidence) {
  if (!cards.usage_scene || evidence.allowSteps) return cards;
  const card = cards.usage_scene;
  return { ...cards, usage_scene: { ...card,
    job: "Show the identifiable product in a supplied photographed state, intact or with already-separated components visible in its identity photos",
    evidenceForm: "The product or component display exactly as supplied in its identity photos; no invented operation or component arrangement",
    readingOrder: ["the photographed product state", "a concise descriptive caption"],
    mustHave: ["the product retains its photographed structure and connections", "the product remains identifiable and at realistic scale"],
    mustNot: ["invented application steps", "invented detachment, reassembly or substitution of parts", "unsupported product states or viewpoints"],
    copyBrief: { ...card.copyBrief, instruction: "Write descriptive product copy only. No procedure, numbered actions or inferred use steps." },
    textSlot: { ...card.textSlot, zone: "a descriptive headline and optional factual supporting text" }
  } };
}

function unsupportedUsageIssues({ plans = [], copy }, evidence) {
  if (!evidence || evidence.allowSteps) return [];
  const plan = plans.find((entry) => entry.slotId === "usage_scene");
  const slotCopy = copy?.slots?.usage_scene;
  const text = [...Object.values(plan?.expressions || {}).flat(), slotCopy?.headline || "", ...(slotCopy?.supporting || [])].join("\n")
    .replace(/\b(?:no|not|without|avoid|never|do not)\b[^.;。\n]*|(?:不要|禁止|不做)[^.;。\n]*/gi, "");
  const numbered = (slotCopy?.supporting || []).some((line) => /^\s*(?:step\s*)?\d+[.)、]\s*/i.test(line));
  return numbered || /step[- ]by[- ]step|(?:three|3)[- ]step|\bstep\s*[123]|步骤[一二三123]|第[一二三123]步|拆装|重新组装/i.test(text)
    ? ["usage_scene: no user-designated step reference exists; remove the invented sequence and show the intact product without rearranging parts"] : [];
}

module.exports = { buildUsageEvidence, usageEvidencePolicy, applyUsageEvidence, unsupportedUsageIssues };
