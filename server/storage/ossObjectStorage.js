const OSS = require("ali-oss");
const fs = require("fs/promises");
const path = require("path");
const Credentials = require("@alicloud/credentials").default;
const { ECSRAMRoleCredentialsProvider } = require("@alicloud/credentials");

function isMissingObject(error) {
  return error?.status === 404 || error?.code === "NoSuchKey";
}

function createOssObjectStorage(options = {}) {
  const prefix = String(options.prefix || process.env.OSS_PREFIX || "frame/");
  const injectedClients = options.dataClient || options.signingClient;
  if (injectedClients && (!options.dataClient || !options.signingClient)) {
    throw new Error("Both dataClient and signingClient are required when injecting OSS clients");
  }

  let clients = injectedClients ? {
    dataClient: options.dataClient,
    signingClient: options.signingClient
  } : null;
  let credentialFingerprint;
  let credentialClient;

  function validateKey(key) {
    const normalizedKey = String(key || "");
    if (!normalizedKey.startsWith(prefix)) throw new Error(`Object key must start with ${prefix} frame prefix`);
    if (path.posix.isAbsolute(normalizedKey) || path.win32.isAbsolute(normalizedKey)) {
      throw new Error("Object key must not be an absolute path");
    }
    if (normalizedKey.includes("\\")) throw new Error("Object key must not contain backslashes");
    if (normalizedKey.split("/").some((segment) => segment === "." || segment === "..")) {
      throw new Error("Object key must not contain relative path segments");
    }
    return normalizedKey;
  }

  async function resolveClients() {
    if (injectedClients) return clients;

    if (!credentialClient) {
      const provider = ECSRAMRoleCredentialsProvider.builder().build();
      credentialClient = new Credentials(null, provider);
    }

    const credential = await credentialClient.getCredential();
    const fingerprint = [credential.accessKeyId, credential.accessKeySecret, credential.securityToken].join("\u0000");
    if (clients && fingerprint === credentialFingerprint) return clients;

    const refreshSTSToken = async () => {
      const refreshed = await credentialClient.getCredential();
      return {
        accessKeyId: refreshed.accessKeyId,
        accessKeySecret: refreshed.accessKeySecret,
        stsToken: refreshed.securityToken
      };
    };
    const common = {
      region: options.region || process.env.OSS_REGION || "oss-cn-heyuan",
      bucket: options.bucket || process.env.OSS_BUCKET || "heci-002",
      accessKeyId: credential.accessKeyId,
      accessKeySecret: credential.accessKeySecret,
      stsToken: credential.securityToken,
      refreshSTSToken
    };
    clients = {
      dataClient: new OSS({
        ...common,
        endpoint: options.endpoint || process.env.OSS_ENDPOINT || "https://oss-cn-heyuan-internal.aliyuncs.com"
      }),
      signingClient: new OSS({
        ...common,
        endpoint: options.publicEndpoint || process.env.OSS_PUBLIC_ENDPOINT || "https://oss-cn-heyuan.aliyuncs.com"
      })
    };
    credentialFingerprint = fingerprint;
    return clients;
  }

  async function putObject({ key, body, contentType, metadata, ifAbsent = false }) {
    const validKey = validateKey(key);
    const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const headers = {
      "x-oss-server-side-encryption": "AES256",
      "Content-Type": contentType,
      ...(ifAbsent ? { "x-oss-forbid-overwrite": "true" } : {}),
      ...Object.fromEntries(Object.entries(metadata || {}).map(([name, value]) => [`x-oss-meta-${name}`, String(value)]))
    };
    const { dataClient } = await resolveClients();
    const result = await dataClient.put(validKey, buffer, { headers });
    return { key: validKey, etag: result.res?.headers?.etag, size: buffer.length };
  }

  async function putFile({ key, filePath, contentType, metadata, ifAbsent = false }) {
    const validKey = validateKey(key);
    const sourceStats = await fs.lstat(filePath);
    if (!sourceStats.isFile() || sourceStats.isSymbolicLink()) throw new Error("Object source must be a regular file");
    const headers = {
      "x-oss-server-side-encryption": "AES256",
      "Content-Type": contentType,
      ...(ifAbsent ? { "x-oss-forbid-overwrite": "true" } : {}),
      ...Object.fromEntries(Object.entries(metadata || {}).map(([name, value]) => [`x-oss-meta-${name}`, String(value)]))
    };
    const { dataClient } = await resolveClients();
    const result = await dataClient.put(validKey, filePath, { headers });
    return { key: validKey, etag: result.res?.headers?.etag, size: sourceStats.size };
  }

  async function getObject({ key }) {
    const validKey = validateKey(key);
    const { dataClient } = await resolveClients();
    const result = await dataClient.get(validKey);
    return {
      body: Buffer.from(result.content),
      contentType: result.res?.headers?.["content-type"],
      etag: result.res?.headers?.etag
    };
  }

  async function getObjectStream({ key }) {
    const validKey = validateKey(key);
    const { dataClient } = await resolveClients();
    const result = await dataClient.getStream(validKey);
    return {
      body: result.stream,
      contentType: result.res?.headers?.["content-type"],
      etag: result.res?.headers?.etag,
      size: Number(result.res?.headers?.["content-length"]) || undefined
    };
  }

  async function deleteObject({ key }) {
    const validKey = validateKey(key);
    const { dataClient } = await resolveClients();
    try {
      await dataClient.delete(validKey);
    } catch (error) {
      if (!isMissingObject(error)) throw error;
    }
  }

  async function createSignedReadUrl({ key, expiresSeconds }) {
    const validKey = validateKey(key);
    const { signingClient } = await resolveClients();
    return signingClient.signatureUrl(validKey, { expires: expiresSeconds });
  }

  async function exists({ key }) {
    const validKey = validateKey(key);
    const { dataClient } = await resolveClients();
    try {
      await dataClient.head(validKey);
      return true;
    } catch (error) {
      if (isMissingObject(error)) return false;
      throw error;
    }
  }

  return { putObject, putFile, getObject, getObjectStream, deleteObject, createSignedReadUrl, exists };
}

module.exports = { createOssObjectStorage };
