(function expose(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FrameUploadFiles = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  function fileIdentity(file) {
    return `${file?.name || ""}::${Number(file?.size) || 0}::${Number(file?.lastModified) || 0}`;
  }

  function mergeImageFiles(current = [], incoming = [], limit = 8) {
    const files = [...current];
    const seen = new Set(files.map(fileIdentity));
    let duplicateCount = 0;
    let overflowCount = 0;

    for (const file of incoming) {
      const identity = fileIdentity(file);
      if (seen.has(identity)) {
        duplicateCount += 1;
        continue;
      }
      if (files.length >= limit) {
        overflowCount += 1;
        continue;
      }
      seen.add(identity);
      files.push(file);
    }

    return { files, duplicateCount, overflowCount };
  }

  function removeImageFile(files = [], identity) {
    return files.filter((file) => fileIdentity(file) !== identity);
  }

  function filesPendingLibrarySave(files = [], savedIdentities = new Set()) {
    return files.filter((file) => !savedIdentities.has(fileIdentity(file)));
  }

  return { fileIdentity, filesPendingLibrarySave, mergeImageFiles, removeImageFile };
});
