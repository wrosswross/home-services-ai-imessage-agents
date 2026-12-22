#!/usr/bin/env node
// Renames the product, the assistant and the domain across the whole repository.
//
//   pnpm rebrand --brand "Acme" --assistant "Ava" --domain "acme.com" \
//     --founder-first "Jordan" --founder-last "Reed"
//
// The current names live in brand.config.json, so the command can be run again
// later with different names. Each name is replaced in three casings (village,
// Village, VILLAGE), in file contents and in file paths, which keeps identifiers,
// environment variables, prompts and tests consistent with each other.
//
// Run it before the first database migration: column and enum names that carry
// the brand are renamed in the Prisma schema and migrations too.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_PATH = "brand.config.json";

// These files describe where the project came from, so they keep the original names.
const UNTOUCHED = new Set(["README.md", "LICENSE", "pnpm-lock.yaml", CONFIG_PATH]);

// The names that are rewritten in every casing. The founder is the person the
// assistant offers to bring into a conversation; the sample one is fictional.
const NAME_KEYS = ["brand", "assistant", "founderFirst", "founderLast"];

const FLAG_KEYS = {
  "--brand": "brand",
  "--assistant": "assistant",
  "--domain": "domain",
  "--founder-first": "founderFirst",
  "--founder-last": "founderLast",
};

const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]*$/;
const DOMAIN_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

const capitalize = (word) => word[0].toUpperCase() + word.slice(1).toLowerCase();

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// One name in the three casings the codebase uses: lower, Capitalized, UPPER.
const casings = (name) => [name.toLowerCase(), capitalize(name), name.toUpperCase()];

/**
 * Builds the ordered list of [pattern, replacement] pairs. The domain goes first
 * so the brand word inside it is not rewritten on its own. It is matched in any
 * casing, and also in the backslash-escaped form tests use inside regular
 * expressions (village\.example\.com).
 */
export function buildReplacements(current, next) {
  const escapedDots = (domain) => domain.replaceAll(".", "\\.");
  const pairs = [
    [new RegExp(escapeRegExp(escapedDots(current.domain)), "gi"), escapedDots(next.domain).replaceAll("$", "$$$$")],
    [new RegExp(escapeRegExp(current.domain), "gi"), next.domain],
  ];
  for (const key of NAME_KEYS) {
    const from = casings(current[key]);
    const to = casings(next[key]);
    from.forEach((word, index) => pairs.push([new RegExp(word, "g"), to[index]]));
  }
  return pairs;
}

export function applyReplacements(text, replacements) {
  return replacements.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}

function parseArgs(argv) {
  const options = { dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--dry-run") options.dryRun = true;
    else if (flag in FLAG_KEYS) options[FLAG_KEYS[flag]] = argv[(index += 1)];
    else throw new Error(`Unknown option: ${flag}`);
  }
  return options;
}

function validate(next) {
  for (const key of NAME_KEYS) {
    if (!NAME_PATTERN.test(next[key])) {
      throw new Error(`${key} must be one word of letters and digits, starting with a letter (got "${next[key]}").`);
    }
  }
  if (!DOMAIN_PATTERN.test(next.domain)) throw new Error(`--domain must look like acme.com (got "${next.domain}").`);
  if (next.brand.toLowerCase() === next.assistant.toLowerCase()) {
    throw new Error("The brand and the assistant need different names.");
  }
}

function trackedFiles() {
  const output = execFileSync("git", ["ls-files", "-z"], { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return output.split("\0").filter(Boolean);
}

// Returns the file as text, or null for binary files (images, fonts, spreadsheets).
function readText(path) {
  const buffer = readFileSync(path);
  return buffer.includes(0) ? null : buffer.toString("utf8");
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const current = JSON.parse(readFileSync(join(REPO_ROOT, CONFIG_PATH), "utf8"));
  const next = {
    brand: options.brand ?? current.brand,
    assistant: options.assistant ?? current.assistant,
    domain: options.domain ?? current.domain,
    founderFirst: options.founderFirst ?? current.founderFirst,
    founderLast: options.founderLast ?? current.founderLast,
  };
  validate(next);

  const replacements = buildReplacements(current, next);
  let changed = 0;
  let renamed = 0;

  for (const relativePath of trackedFiles()) {
    if (UNTOUCHED.has(relativePath)) continue;
    const path = join(REPO_ROOT, relativePath);
    const text = readText(path);
    if (text !== null) {
      const rewritten = applyReplacements(text, replacements);
      if (rewritten !== text) {
        changed += 1;
        if (!options.dryRun) writeFileSync(path, rewritten);
      }
    }
    const newRelativePath = applyReplacements(relativePath, replacements);
    if (newRelativePath !== relativePath) {
      renamed += 1;
      if (!options.dryRun) {
        const newPath = join(REPO_ROOT, newRelativePath);
        mkdirSync(dirname(newPath), { recursive: true });
        renameSync(path, newPath);
      }
    }
  }

  if (!options.dryRun) writeFileSync(join(REPO_ROOT, CONFIG_PATH), `${JSON.stringify(next, null, 2)}\n`);
  const verb = options.dryRun ? "Would change" : "Changed";
  console.log(`${verb} ${changed} files and rename ${renamed} paths: ${current.brand} -> ${next.brand}, ${current.assistant} -> ${next.assistant}, ${current.domain} -> ${next.domain}.`);
  if (!options.dryRun) console.log("Run `pnpm check` to confirm everything still passes.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
