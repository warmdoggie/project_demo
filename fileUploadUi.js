(function expose(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FrameFileUploadUi = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  function replaceInputFiles(input, files, createDataTransfer = () => new DataTransfer()) {
    const transfer = createDataTransfer();
    files.forEach((file) => transfer.items.add(file));
    input.files = transfer.files;
  }

  function renderThumbnailPreviews({ document, target, items = [], onRemove, altPrefix = "已选择图片", removable = true }) {
    target.replaceChildren();
    items.forEach((item, index) => {
      const wrapper = document.createElement("div");
      wrapper.className = "file-upload-preview-item";
      const image = document.createElement(item.url ? "img" : "span");
      if (item.url) {
        image.src = item.url;
        image.alt = `${altPrefix} ${index + 1}`;
      } else {
        image.className = "file-upload-preview-fallback";
        image.setAttribute("role", "img");
        image.setAttribute("aria-label", `${altPrefix} ${index + 1}，预览不可用`);
        image.textContent = "▧";
      }
      wrapper.append(image);
      if (!removable) {
        target.append(wrapper);
        return;
      }
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "file-upload-preview-remove";
      remove.setAttribute("aria-label", `删除第 ${index + 1} 张图片`);
      remove.textContent = "×";
      remove.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        onRemove(index);
      });
      wrapper.append(remove);
      target.append(wrapper);
    });
  }

  return { renderThumbnailPreviews, replaceInputFiles };
});
