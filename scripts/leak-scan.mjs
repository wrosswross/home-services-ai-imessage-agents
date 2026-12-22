#!/usr/bin/env node
// Fails the build when a tracked file contains something that must never
// ship in this repository: a denied name or number, a phone number that
// could belong to a real person, or an email address at a real domain.
//
// The phone and email rules always run. Denied names and numbers are optional:
// they are read as SHA-256 hashes from a private file (.leak-denylist, never
// committed), because even a hashed list of short names can be reversed.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DENYLIST_FILE = process.env.LEAK_DENYLIST_FILE ?? ".leak-denylist";

// One SHA-256 hash per line; blank lines and lines starting with # are ignored.
function loadDeniedHashes() {
  if (!existsSync(DENYLIST_FILE)) return new Set();
  const lines = readFileSync(DENYLIST_FILE, "utf8").split(/\r?\n/);
  return new Set(lines.map((line) => line.trim()).filter((line) => line && !line.startsWith("#")));
}

const DENIED_HASHES = loadDeniedHashes();

const ALLOWED_EMAIL =
  /(?:^|[@.])example\.(?:com|org|net)$|\.(?:invalid|test)$|(?:^|[@.])agentmail\.to$|^noreply@anthropic\.com$/;

// North American numbers written the common ways: +14045550101,
// (404) 555-0101, 404-555-0101, 404.555.0101.
const PHONE = /\+1\d{10}\b|\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi;
// "user:password@host" inside a connection string is not an email address.
const URL_CREDENTIALS = /\w+:\/\/[^\s@/"']+@[\w.-]+/g;
// Split camelCase before lowercasing so a name inside an identifier
// (ownerSmithPhone) is still seen as its own word.
const CAMEL_BOUNDARY = /([a-z0-9])([A-Z])/g;
const WORD = /[a-z0-9]+/g;

const BINARY = /\.(png|jpe?g|gif|ico|woff2?|ttf|otf|pdf|xlsx|zip)$/i;
const SKIPPED = new Set(["pnpm-lock.yaml"]);

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/**
 * True for numbers no real person can hold: a 555 area code or exchange,
 * the unassigned 999 area code, or an area code or exchange starting with
 * 0 or 1, which the North American numbering plan never assigns.
 */
function isUnassignablePhone(match) {
  const digits = match.replace(/\D/g, "").slice(-10);
  const area = digits.slice(0, 3);
  const exchange = digits.slice(3, 6);
  return area === "555" || area === "999" || exchange === "555" || /^[01]/.test(area) || /^[01]/.test(exchange);
}

/** Every problem found on one line, as short human-readable strings. */
export function findLeaks(line) {
  const leaks = [];
  const words = line.replace(CAMEL_BOUNDARY, "$1 $2").toLowerCase().match(WORD) ?? [];
  for (const word of words) {
    // The word itself is not printed: the report must not leak it either.
    if (DENIED_HASHES.has(sha256(word))) leaks.push(`denied word (${word.length} characters)`);
  }
  for (const phone of line.match(PHONE) ?? []) {
    if (!isUnassignablePhone(phone)) leaks.push("phone number a real person could hold");
  }
  for (const email of line.replace(URL_CREDENTIALS, "").match(EMAIL) ?? []) {
    if (!ALLOWED_EMAIL.test(email.toLowerCase())) leaks.push("email address at a real domain");
  }
  return leaks;
}

function scanTrackedFiles() {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((file) => file && !BINARY.test(file) && !SKIPPED.has(file));

  const findings = [];
  for (const file of files) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      for (const leak of findLeaks(line)) findings.push(`${file}:${index + 1}  ${leak}`);
    });
  }
  return { fileCount: files.length, findings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { fileCount, findings } = scanTrackedFiles();
  if (findings.length > 0) {
    console.error(`Leak scan failed with ${findings.length} finding(s):\n` + findings.join("\n"));
    process.exit(1);
  }
  console.log(`Leak scan passed: ${fileCount} files clean.`);
}
