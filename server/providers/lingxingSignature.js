const crypto = require("node:crypto");

function stableValue(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return JSON.stringify(value.map((item) => stableJsonValue(item)));
  if (typeof value === "object") return JSON.stringify(stableJsonValue(value));
  return String(value);
}

function stableJsonValue(value) {
  if (Array.isArray(value)) return value.map((item) => stableJsonValue(item));
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce((result, key) => {
      result[key] = stableJsonValue(value[key]);
      return result;
    }, {});
  }
  return value;
}

function aesAlgorithmForKey(key) {
  if (![16, 24, 32].includes(key.length)) {
    const error = new Error("Lingxing App ID must be 16, 24, or 32 UTF-8 bytes for AES signing");
    error.code = "LINGXING_CONFIGURATION_ERROR";
    throw error;
  }
  return `aes-${key.length * 8}-ecb`;
}

function signLingxingParams({ appId, params = {} }) {
  const key = Buffer.from(String(appId || ""), "utf8");
  const serialized = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([name, value]) => [name, stableValue(value)])
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  const md5 = crypto.createHash("md5").update(serialized, "utf8").digest("hex").toUpperCase();
  const cipher = crypto.createCipheriv(aesAlgorithmForKey(key), key, null);
  cipher.setAutoPadding(true);
  return Buffer.concat([cipher.update(md5, "utf8"), cipher.final()]).toString("base64");
}

module.exports = {
  signLingxingParams,
  stableValue
};
