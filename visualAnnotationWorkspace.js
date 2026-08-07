(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameVisualAnnotationWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  const sectionNames = new Set(["project", "import", "prefill", "workbench", "adjudication"]);

  function create(options = {}) {
    if (typeof options.request !== "function") throw new Error("request is required");
    if (typeof options.getCurrentUser !== "function") throw new Error("getCurrentUser is required");

    const documentRef = options.document || globalThis.document;
    const root = options.root || documentRef?.querySelector("#visualAnnotationView") || null;
    const sections = root ? [...root.querySelectorAll("[data-visual-annotation-section]")] : [];
    let activeSection = null;

    function showSection(name) {
      if (!sectionNames.has(name)) throw new Error(`Unknown visual annotation section: ${name}`);
      sections.forEach((section) => {
        section.hidden = section.dataset.visualAnnotationSection !== name;
      });
      activeSection = name;
      return name;
    }

    showSection(options.initialSection || "project");

    return {
      getActiveSection: () => activeSection,
      getCurrentUser: options.getCurrentUser,
      showSection
    };
  }

  return { create };
}));
