// Shared vi.mock factory for "@/lib/channels/blooio/client".
//
// Why this exists: several suites hand-listed the two or three client exports
// they cared about. When `blooioAdapter` grew an import of
// `blooioSendAttachments`, every one of those suites failed at
// COLLECTION time with "No <export> is defined on the mock"; the whole file
// stopped running, silently dropping coverage on group delivery and the
// full-pipeline tool assertions.
//
// This factory reads the real module's shape and replaces every function export
// with a vi.fn(), so a new export is auto-stubbed and no test file needs to
// change. Nothing real is ever invoked: only the module's bindings are read,
// and every callable is swapped before the mock is returned.
//
// Not named *.test.ts on purpose; vitest's `include` would otherwise collect
// this file as a suite.

import { vi } from "vitest";

type BlooioClientModule = typeof import("@/lib/channels/blooio/client");

/**
 * Build a fully stubbed blooio client module, then apply `overrides` for the
 * exports a suite actually asserts on.
 *
 * ```ts
 * vi.mock("@/lib/channels/blooio/client", async (importOriginal) =>
 *   stubBlooioClient(importOriginal, { blooioSendMessage: mockSend }),
 * );
 * ```
 */
export async function stubBlooioClient(
  importOriginal: () => Promise<unknown>,
  overrides: Partial<Record<keyof BlooioClientModule, unknown>> = {},
): Promise<Record<string, unknown>> {
  const actual = (await importOriginal()) as Record<string, unknown>;

  const stubbed = Object.fromEntries(
    Object.entries(actual).map(([key, value]) => [
      key,
      typeof value === "function" ? vi.fn() : value,
    ]),
  );

  return { ...stubbed, ...overrides };
}
