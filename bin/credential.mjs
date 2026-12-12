#!/usr/bin/env node
/**
 * Credential store for job-agent. Same on Windows and macOS.
 *
 * Passwords live in a file under the user profile, never in the workspace,
 * command arguments, or logs. `ensure`, `has`, and `delete` do not print the
 * password. `get` prints only the password, for an Ego script to read in memory.
 *
 * Usage:
 *   node bin/credential.mjs ensure --service <prefix> [--site <url-or-host>] --account <email> [--store <file>]
 *   node bin/credential.mjs has    --service <prefix> [--site <url-or-host>] --account <email> [--store <file>]
 *   node bin/credential.mjs get    --service <prefix> [--site <url-or-host>] --account <email> [--store <file>]
 *   node bin/credential.mjs delete --service <prefix> [--site <url-or-host>] --account <email> [--store <file>]
 */

import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SAFE_TOKEN_RE = /^[A-Za-z0-9._:@/+=-]+$/;
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOWER = "abcdefghijkmnopqrstuvwxyz";
const DIGITS = "23456789";
const SYMBOLS = "!@#$%^&*-_=+";
const ALL_CHARS = UPPER + LOWER + DIGITS + SYMBOLS;
const PASSWORD_LENGTH = 24;

export function normalizeSiteHost(site) {
  if (!site) return "";
  const trimmed = String(site).trim();
  if (!trimmed) return "";
  let host = trimmed;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    const parsed = new URL(trimmed);
    host = parsed.hostname;
  } else {
    host = trimmed.replace(/^\/+/, "").split(/[/?#]/)[0].split(":")[0];
  }
  host = host.toLowerCase();
  if (!host || !/^[a-z0-9.-]+$/.test(host)) {
    throw new Error(`Invalid site hostname: ${site}`);
  }
  return host;
}

export function resolveServiceName(service, site) {
  if (!service || typeof service !== "string") {
    throw new Error("Missing required --service");
  }
  const cleanService = service.trim();
  if (!SAFE_TOKEN_RE.test(cleanService)) {
    throw new Error(`Invalid service name: ${service}`);
  }
  if (!site) return cleanService;
  const host = normalizeSiteHost(site);
  if (cleanService.endsWith(`:${host}`)) return cleanService;
  return `${cleanService}:${host}`;
}

function validateAccount(account) {
  if (!account || typeof account !== "string") {
    throw new Error("Missing required --account");
  }
  const clean = account.trim();
  if (!SAFE_TOKEN_RE.test(clean)) {
    throw new Error(`Invalid account identifier: ${account}`);
  }
  return clean;
}

function pickChar(charset) {
  return charset[crypto.randomInt(0, charset.length)];
}

function generateStrongPassword() {
  const chars = [
    pickChar(UPPER),
    pickChar(UPPER),
    pickChar(LOWER),
    pickChar(LOWER),
    pickChar(DIGITS),
    pickChar(DIGITS),
    pickChar(SYMBOLS),
    pickChar(SYMBOLS),
  ];
  while (chars.length < PASSWORD_LENGTH) {
    chars.push(pickChar(ALL_CHARS));
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  if (!/^[A-Za-z0-9]/.test(chars[0])) {
    const idx = chars.findIndex((c) => /^[A-Za-z0-9]/.test(c));
    const tmp = chars[0];
    chars[0] = chars[idx];
    chars[idx] = tmp;
  }
  return chars.join("");
}

export function defaultStorePath() {
  if (process.env.JOB_AGENT_CREDENTIALS) return process.env.JOB_AGENT_CREDENTIALS;
  return path.join(os.homedir(), ".local", "share", "job-agent", "credentials.json");
}

function resolveStorePath(explicit) {
  const chosen = explicit || defaultStorePath();
  if (!chosen || chosen.includes("\0")) throw new Error("Invalid credential store path");
  return path.resolve(chosen);
}

function emptyStore() {
  return { version: 1, items: [] };
}

function readStore(storePath) {
  if (!fs.existsSync(storePath)) return emptyStore();
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
  } catch {
    throw new Error(`Credential store is not valid JSON: ${storePath}`);
  }
  if (!parsed || !Array.isArray(parsed.items)) {
    throw new Error(`Credential store has no items list: ${storePath}`);
  }
  return parsed;
}

function writeStore(storePath, data) {
  fs.mkdirSync(path.dirname(storePath), { recursive: true, mode: 0o700 });
  const tmp = `${storePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, storePath);
  try {
    fs.chmodSync(storePath, 0o600);
  } catch {
    // Windows may ignore Unix modes. The file still stays in the user profile.
  }
}

function findItem(store, service, account) {
  return store.items.find((item) => item.service === service && item.account === account) || null;
}

export function readPassword({ service, site, account, store }) {
  const fullService = resolveServiceName(service, site);
  const cleanAccount = validateAccount(account);
  const item = findItem(readStore(resolveStorePath(store)), fullService, cleanAccount);
  if (!item || typeof item.password !== "string" || !item.password) {
    throw new Error(`No saved password for service=${fullService}`);
  }
  return item.password;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { service: "", site: "", account: "", store: "" };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--service" || flag === "-s") {
      opts.service = rest[++i] || "";
    } else if (flag === "--site") {
      opts.site = rest[++i] || "";
    } else if (flag === "--account" || flag === "-a") {
      opts.account = rest[++i] || "";
    } else if (flag === "--store") {
      opts.store = rest[++i] || "";
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return { command, opts };
}

function selfTest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "job-agent-cred-"));
  const store = path.join(dir, "credentials.json");
  const service = "job-agent-test";
  const account = "maya.lin.test@example.com";
  try {
    const created = runCommand("ensure", { service, account, store, site: "http://localhost:9/jobs/x" });
    if (!created.stdout.includes("status: created") || created.stdout.includes("password")) {
      throw new Error("ensure printed a bad status");
    }
    const again = runCommand("ensure", { service, account, store, site: "localhost" });
    if (!again.stdout.includes("status: existing")) throw new Error("second ensure did not find the saved item");
    const first = runCommand("get", { service, account, store, site: "localhost" });
    const second = runCommand("get", { service, account, store, site: "localhost" });
    if (!first.stdout.trim() || first.stdout.trim() !== second.stdout.trim()) {
      throw new Error("get did not return a stable password");
    }
    if (created.stdout.includes(first.stdout.trim())) throw new Error("ensure leaked the password");
    runCommand("delete", { service, account, store, site: "localhost" });
    const missing = runCommand("get", { service, account, store, site: "localhost" });
    if (missing.status === 0) throw new Error("get succeeded after delete");
    console.log("credential self-test: pass");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runCommand(command, opts) {
  const args = [fileURLToPath(import.meta.url), command, "--service", opts.service, "--account", opts.account, "--store", opts.store];
  if (opts.site) args.push("--site", opts.site);
  return spawnSync(process.execPath, args, { encoding: "utf8" });
}

function statusLines(status, service, account) {
  console.log(`status: ${status}\nservice: ${service}\naccount: ${account}`);
}

function main() {
  if (process.argv[2] === "--self-test") {
    try {
      selfTest();
    } catch (err) {
      console.error(`ERROR: ${err.message}`);
      process.exit(1);
    }
    return;
  }

  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(2);
  }

  const { command, opts } = parsed;
  if (!["ensure", "has", "get", "delete"].includes(command)) {
    console.error("Usage: node bin/credential.mjs <ensure|has|get|delete> --service <service> [--site <url-or-host>] --account <account> [--store <file>]");
    process.exit(2);
  }

  let fullService;
  let account;
  let storePath;
  try {
    fullService = resolveServiceName(opts.service, opts.site);
    account = validateAccount(opts.account);
    storePath = resolveStorePath(opts.store);
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(2);
  }

  const store = readStore(storePath);
  const existing = findItem(store, fullService, account);

  if (command === "has") {
    statusLines(existing ? "existing" : "missing", fullService, account);
    process.exit(existing ? 0 : 1);
  }

  if (command === "get") {
    if (!existing) {
      console.error(`ERROR: No saved password for service=${fullService}`);
      process.exit(1);
    }
    process.stdout.write(`${existing.password}\n`);
    return;
  }

  if (command === "delete") {
    if (!existing) {
      statusLines("missing", fullService, account);
      return;
    }
    store.items = store.items.filter((item) => item !== existing);
    writeStore(storePath, store);
    statusLines("deleted", fullService, account);
    return;
  }

  if (existing) {
    statusLines("existing", fullService, account);
    return;
  }

  store.items.push({ service: fullService, account, password: generateStrongPassword() });
  writeStore(storePath, store);
  statusLines("created", fullService, account);
}

const thisFile = fs.realpathSync(fileURLToPath(import.meta.url));
if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === thisFile) {
  main();
}
