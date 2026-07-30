function renderMockGeneratedImage(index) {
  const normalizedIndex = String(index || "1").replace(/[^\d]/g, "") || "1";
  const label = `Mock ${normalizedIndex}`;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800">',
    '<rect width="800" height="800" fill="#f5f7f8"/>',
    '<rect x="80" y="80" width="640" height="640" rx="24" fill="#ffffff" stroke="#d8dee4" stroke-width="2"/>',
    `<text x="400" y="380" text-anchor="middle" font-family="Arial, sans-serif" font-size="52" font-weight="700" fill="#24313f">${label}</text>`,
    '<text x="400" y="440" text-anchor="middle" font-family="Arial, sans-serif" font-size="24" fill="#65758b">generated preview placeholder</text>',
    "</svg>"
  ].join("");
}

function sendMockGeneratedImage(req, res) {
  res.type("image/svg+xml").send(renderMockGeneratedImage(req.params.index));
}

module.exports = {
  renderMockGeneratedImage,
  sendMockGeneratedImage
};
