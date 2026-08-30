(function exposeSingleConversationContext(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSingleConversationContext = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  function normalizeReference(reference) {
    if (!reference?.id) throw new TypeError("Conversation references require an id");
    return { ...reference, id: String(reference.id) };
  }

  function createConversation({ fixedReferences = [], turns = [], generatedReference = null } = {}) {
    return {
      fixedReferences: fixedReferences.map(normalizeReference),
      turns: turns.map((turn) => ({ ...turn })),
      generatedReference: generatedReference ? normalizeReference(generatedReference) : null
    };
  }

  function recordTurn(conversation, { prompt, generatedReference }) {
    const current = createConversation(conversation);
    const normalizedPrompt = String(prompt || "").trim();
    if (!normalizedPrompt) throw new TypeError("Conversation turns require a prompt");
    return {
      ...current,
      turns: [...current.turns, { prompt: normalizedPrompt }],
      generatedReference: generatedReference
        ? normalizeReference(generatedReference)
        : current.generatedReference
    };
  }

  function referencesForNextTurn(conversation) {
    const current = createConversation(conversation);
    return [current.generatedReference, ...current.fixedReferences].filter(Boolean);
  }

  return { createConversation, recordTurn, referencesForNextTurn };
}));
