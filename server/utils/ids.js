const crypto = require("crypto");

function createId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
}

module.exports = {
  createId
};
