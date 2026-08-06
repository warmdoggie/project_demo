function storedAssetUrl(assetId) {
  return `/api/stored-objects/assets/${assetId}`;
}

function storedReferenceUrl(referenceId) {
  return `/api/stored-objects/reference-assets/${referenceId}`;
}

module.exports = { storedAssetUrl, storedReferenceUrl };
