function selectionCountOf(version) {
  const stored = Number(version?.selectionCount);
  if (Number.isInteger(stored) && stored >= 0) return stored;
  return version?.isSelected === true ? 1 : 0;
}

module.exports = {
  selectionCountOf
};
