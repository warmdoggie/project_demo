function storedAssetUrl(assetId) {
  return `/api/stored-objects/assets/${assetId}`;
}

function storedReferenceUrl(referenceId) {
  return `/api/stored-objects/reference-assets/${referenceId}`;
}

function storedProductImageUrl(productImageId) {
  return `/api/stored-objects/product-images/${productImageId}`;
}

module.exports = { storedAssetUrl, storedProductImageUrl, storedReferenceUrl };
