(function precisionRegionSelectionModule() {
  function getContainedImageRect(frameRect, naturalWidth, naturalHeight) {
    const scale = Math.min(frameRect.width / naturalWidth, frameRect.height / naturalHeight);
    const width = naturalWidth * scale;
    const height = naturalHeight * scale;
    return {
      left: frameRect.left + (frameRect.width - width) / 2,
      top: frameRect.top + (frameRect.height - height) / 2,
      width,
      height
    };
  }

  function clamp(value, minimum, maximum) {
    return Math.min(Math.max(value, minimum), maximum);
  }

  function selectionFromPointers(imageRect, start, end, minimumPixels = 8) {
    const startX = clamp(start.clientX, imageRect.left, imageRect.left + imageRect.width);
    const startY = clamp(start.clientY, imageRect.top, imageRect.top + imageRect.height);
    const endX = clamp(end.clientX, imageRect.left, imageRect.left + imageRect.width);
    const endY = clamp(end.clientY, imageRect.top, imageRect.top + imageRect.height);
    const left = Math.min(startX, endX);
    const top = Math.min(startY, endY);
    const width = Math.abs(endX - startX);
    const height = Math.abs(endY - startY);

    if (width < minimumPixels || height < minimumPixels) return null;
    return {
      x: (left - imageRect.left) / imageRect.width,
      y: (top - imageRect.top) / imageRect.height,
      width: width / imageRect.width,
      height: height / imageRect.height
    };
  }

  const api = { getContainedImageRect, selectionFromPointers };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.PrecisionRegionSelection = api;
})();
