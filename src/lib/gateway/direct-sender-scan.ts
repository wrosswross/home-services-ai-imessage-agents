// Finds source files that reach a customer-capable channel client directly
// instead of through the gateway.
// Used by the import-boundary test; kept out of the test so the allowlist can
// be regenerated with the same logic.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** Modules that put a message on the wire. */
export const CHANNEL_MODULES = [
  "@/lib/channels/blooio/client",
  "@/lib/channels/blooio/v2-resources",
  "@/lib/channels/blooio/adapter",
  "@/lib/channels/agentmail/client",
  "@/lib/channels/agentmail/outbound",
  "@/lib/channels/resend/client",
  "@/lib/delivery/dispatch-to-customer",
  "@/lib/delivery/sms-link-preview",
  "@/lib/delivery/customer-provider-group",
] as const;

/** Where importing them is the point. */
const OWNERS = ["src/lib/gateway/", "src/lib/channels/", "src/__tests__/", "src/eval/", "src/qa/"];

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
}

/** A value import (not `import type`) of a channel module, static or dynamic. */
export function importsChannelModule(source: string): boolean {
  return CHANNEL_MODULES.some((mod) => {
    const escaped = mod.replace(/[/.]/g, (c) => `\\${c}`);
    const staticImport = new RegExp(`^\\s*import\\s+(?!type\\b)[^;]*?from\\s+["']${escaped}["']`, "m");
    const dynamicImport = new RegExp(`import\\(\\s*["']${escaped}["']\\s*\\)`);
    return staticImport.test(source) || dynamicImport.test(source);
  });
}

export function findDirectSenders(root: string): string[] {
  const files: string[] = [];
  walk(path.join(root, "src"), files);
  return files
    .map((file) => path.relative(root, file).split(path.sep).join("/"))
    .filter((rel) => !OWNERS.some((owner) => rel.startsWith(owner)))
    .filter((rel) => importsChannelModule(readFileSync(path.join(root, rel), "utf8")))
    .sort();
}
