#!/usr/bin/env node
/**
 * OS credential store helper for job-agent (macOS Keychain).
 *
 * Generates and stores ATS site passwords via `security -i` stdin so passwords
 * never appear in command arguments, stdout, logs, or workspace files.
 *
 * Usage:
 *   node bin/credential.mjs ensure --service <prefix> [--site <url-or-host>] --account <email>
 *   node bin/credential.mjs has    --service <prefix> [--site <url-or-host>] --account <email>
 *   node bin/credential.mjs delete --service <prefix> [--site <url-or-host>] --account <email>
 */

import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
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

function hasKeychainItem(service, account) {
  const res = spawnSync("security", ["find-generic-password", "-s", service, "-a", account], {
    stdio: "ignore",
  });
  return res.status === 0;
}

function saveKeychainItem(service, account, password) {
  const cmd = `add-generic-password -U -a "${account}" -s "${service}" -w "${password}"\n`;
  const res = spawnSync("security", ["-i"], {
    input: cmd,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (res.status !== 0) {
    throw new Error(`security -i failed with exit code ${res.status}`);
  }
  if (!hasKeychainItem(service, account)) {
    throw new Error(`Failed to verify saved Keychain item for service=${service}`);
  }
}

function deleteKeychainItem(service, account) {
  const res = spawnSync("security", ["delete-generic-password", "-s", service, "-a", account], {
    stdio: "ignore",
  });
  return res.status === 0;
}

export function readPassword({ service, site, account }) {
  const fullService = resolveServiceName(service, site);
  const cleanAccount = validateAccount(account);
  return execFileSync(
    "security",
    ["find-generic-password", "-s", fullService, "-a", cleanAccount, "-w"],
    { encoding: "utf8" }
  ).trim();
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { service: "", site: "", account: "" };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--service" || flag === "-s") {
      opts.service = rest[++i] || "";
    } else if (flag === "--site") {
      opts.site = rest[++i] || "";
    } else if (flag === "--account" || flag === "-a") {
      opts.account = rest[++i] || "";
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return { command, opts };
}

function main() {
  if (process.platform !== "darwin") {
    console.error("ERROR: bin/credential.mjs requires macOS Keychain (darwin)");
    process.exit(1);
  }

  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(2);
  }

  const { command, opts } = parsed;
  if (!["ensure", "has", "delete"].includes(command)) {
    console.error("Usage: node bin/credential.mjs <ensure|has|delete> --service <service> [--site <url-or-host>] --account <account>");
    process.exit(2);
  }

  let fullService;
  let account;
  try {
    fullService = resolveServiceName(opts.service, opts.site);
    account = validateAccount(opts.account);
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(2);
  }

  if (command === "has") {
    if (hasKeychainItem(fullService, account)) {
      console.log(`status: existing\nservice: ${fullService}\naccount: ${account}`);
      process.exit(0);
    }
    console.log(`status: missing\nservice: ${fullService}\naccount: ${account}`);
    process.exit(1);
  }

  if (command === "delete") {
    const deleted = deleteKeychainItem(fullService, account);
    console.log(`status: ${deleted ? "deleted" : "missing"}\nservice: ${fullService}\naccount: ${account}`);
    process.exit(0);
  }

  if (hasKeychainItem(fullService, account)) {
    console.log(`status: existing\nservice: ${fullService}\naccount: ${account}`);
    process.exit(0);
  }

  const password = generateStrongPassword();
  saveKeychainItem(fullService, account, password);
  console.log(`status: created\nservice: ${fullService}\naccount: ${account}`);
}

const thisFile = fs.realpathSync(fileURLToPath(import.meta.url));
if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === thisFile) {
  main();
}
