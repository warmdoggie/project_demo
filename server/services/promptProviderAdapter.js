function adaptPromptSections(provider, sections) {
  if (provider === "apimart-gemini") {
    return [
      sections.task,
      sections.scope,
      sections.productFacts,
      sections.productIdentity,
      sections.composition,
      sections.styleReference,
      sections.atmosphere,
      sections.copy,
      sections.consistency
    ].filter(Boolean).join("\n\n");
  }
  return Object.values(sections).filter(Boolean).join("\n\n");
}

module.exports = { adaptPromptSections };
