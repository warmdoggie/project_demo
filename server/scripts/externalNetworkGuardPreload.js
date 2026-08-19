const fs = require("node:fs");
const net = require("node:net");
const tls = require("node:tls");
const http = require("node:http");
const https = require("node:https");

const auditFile = String(process.env.FRAME_EXTERNAL_NETWORK_AUDIT_FILE || "").trim();
const child = String(process.env.FRAME_EXTERNAL_NETWORK_CHILD || "unknown-child");

function normalizedHost(value) {
  let host = String(value || "localhost").trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host.startsWith("::ffff:")) host = host.slice("::ffff:".length);
  return host;
}

function isLoopback(hostInput) {
  const host = normalizedHost(hostInput);
  if (host === "localhost" || host === "::1") return true;
  if (net.isIP(host) === 4) return host.split(".")[0] === "127";
  return false;
}

function appendAudit(classification, transport, hostInput, portInput) {
  if (!auditFile) return;
  const host = normalizedHost(hostInput);
  const port = String(portInput || "").trim();
  fs.appendFileSync(auditFile, `${JSON.stringify({
    timestamp: new Date().toISOString(),
    pid: process.pid,
    child,
    classification,
    transport,
    target: port ? `${host}:${port}` : host
  })}\n`, "utf8");
}

function guard(transport, host, port) {
  const classification = isLoopback(host) ? "local" : "external";
  appendAudit(classification, transport, host, port);
  if (classification === "external") {
    const error = new Error(`External network target blocked during offline verification: ${normalizedHost(host)}`);
    error.code = "EXTERNAL_NETWORK_BLOCKED";
    throw error;
  }
}

function urlTarget(input) {
  const raw = typeof input === "string" || input instanceof URL ? input : input?.url;
  const parsed = new URL(raw);
  return { host: parsed.hostname, port: parsed.port || (parsed.protocol === "https:" ? "443" : "80") };
}

function httpTarget(args, defaultPort) {
  const first = args[0];
  if (typeof first === "string" || first instanceof URL) return urlTarget(first);
  const options = first || {};
  if (options.socketPath) return { host: "localhost", port: "socket" };
  let host = options.hostname || options.host || "localhost";
  let port = options.port || defaultPort;
  if (!options.hostname && typeof host === "string" && /^\[[^\]]+\]:\d+$/.test(host)) {
    const match = host.match(/^\[([^\]]+)\]:(\d+)$/);
    host = match[1];
    port = match[2];
  } else if (!options.hostname && typeof host === "string" && /^[^:]+:\d+$/.test(host)) {
    const separator = host.lastIndexOf(":");
    port = host.slice(separator + 1);
    host = host.slice(0, separator);
  }
  return { host, port };
}

function netTarget(rawArgs) {
  const args = Array.isArray(rawArgs[0]) ? rawArgs[0] : rawArgs;
  const first = args[0];
  if (first && typeof first === "object") {
    if (first.path && !first.host && !first.hostname) return { host: "localhost", port: "socket" };
    return { host: first.host || first.hostname || "localhost", port: first.port || "" };
  }
  if (typeof first === "number" || /^\d+$/.test(String(first || ""))) {
    const second = args[1];
    const host = typeof second === "string" ? second : second?.host || second?.hostname || "localhost";
    return { host, port: first };
  }
  return { host: "localhost", port: "socket" };
}

if (typeof global.fetch === "function") {
  const originalFetch = global.fetch;
  global.fetch = function guardedFetch(input, options) {
    const target = urlTarget(input);
    guard("fetch", target.host, target.port);
    return originalFetch.call(this, input, options);
  };
}

for (const [module, defaultPort, name] of [[http, "80", "http"], [https, "443", "https"]]) {
  const originalRequest = module.request;
  const originalGet = module.get;
  module.request = function guardedRequest(...args) {
    const target = httpTarget(args, defaultPort);
    guard(`${name}.request`, target.host, target.port);
    return originalRequest.apply(this, args);
  };
  module.get = function guardedGet(...args) {
    const target = httpTarget(args, defaultPort);
    guard(`${name}.get`, target.host, target.port);
    return originalGet.apply(this, args);
  };
}

const originalNetConnect = net.connect;
const originalNetCreateConnection = net.createConnection;
const originalSocketConnect = net.Socket.prototype.connect;
net.connect = function guardedNetConnect(...args) {
  const target = netTarget(args);
  guard("net.connect", target.host, target.port);
  return originalNetConnect.apply(this, args);
};
net.createConnection = function guardedNetCreateConnection(...args) {
  const target = netTarget(args);
  guard("net.createConnection", target.host, target.port);
  return originalNetCreateConnection.apply(this, args);
};
net.Socket.prototype.connect = function guardedSocketConnect(...args) {
  const target = netTarget(args);
  guard("net.Socket.connect", target.host, target.port);
  return originalSocketConnect.apply(this, args);
};

const originalTlsConnect = tls.connect;
tls.connect = function guardedTlsConnect(...args) {
  const target = netTarget(args);
  guard("tls.connect", target.host, target.port);
  return originalTlsConnect.apply(this, args);
};
