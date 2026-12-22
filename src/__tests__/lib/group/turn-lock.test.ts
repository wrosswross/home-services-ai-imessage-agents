// Unit tests for the group turn lock (CAS on collected_facts).

import { beforeEach, describe, expect, it, vi } from "vitest";

const mockExecuteRaw = vi.hoisted(() => vi.fn());
const mockFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $executeRaw: mockExecuteRaw,
    message: { findMany: mockFindMany },
  },
}));

import {
  acquireGroupTurnLock,
  findUnansweredGroupInboundsSince,
  GROUP_TURN_LOCK_KEY,
  releaseGroupTurnLock,
} from "@/lib/group/turn-lock";

const CONV_ID = "5a3e0000-0000-4000-8000-000000000002";

type StoredLock = { token: string; until: string };

const state: { lock: StoredLock | null } = { lock: null };

function sqlParts(query: unknown): { sql: string; values: unknown[] } {
  if (query && typeof query === "object" && "strings" in query && "values" in query) {
    const q = query as { strings: readonly string[]; values: unknown[] };
    return { sql: q.strings.join("?"), values: [...q.values] };
  }
  return { sql: String(query), values: [] };
}

function lockIsHeld(nowMs: number = Date.now()): boolean {
  if (!state.lock) return false;
  return Date.parse(state.lock.until) >= nowMs;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.lock = null;
  mockExecuteRaw.mockImplementation(async (query: unknown) => {
    const { sql, values } = sqlParts(query);
    if (sql.includes("INSERT INTO comms.conversation_contexts")) {
      return 1;
    }
    if (sql.includes("jsonb_build_object")) {
      const token = String(values[0] ?? "");
      const until = String(values[1] ?? "");
      if (lockIsHeld()) return 0;
      state.lock = { token, until };
      return 1;
    }
    if (sql.includes("- '__group_turn_lock'") || sql.includes(`- '${GROUP_TURN_LOCK_KEY}'`)) {
      const token = String(values[1] ?? values[0] ?? "");
      if (state.lock?.token === token) {
        state.lock = null;
        return 1;
      }
      return 0;
    }
    return 0;
  });
  mockFindMany.mockResolvedValue([]);
});

describe("acquireGroupTurnLock / releaseGroupTurnLock", () => {
  it("acquires on empty facts; a second acquire with an unexpired lock fails", async () => {
    const first = await acquireGroupTurnLock(CONV_ID);
    expect(first.acquired).toBe(true);
    if (first.acquired) {
      expect(first.token.length).toBeGreaterThan(0);
      expect(state.lock?.token).toBe(first.token);
    }

    const second = await acquireGroupTurnLock(CONV_ID);
    expect(second).toEqual({ acquired: false });
    expect(state.lock?.token).toBe(first.acquired ? first.token : undefined);
  });

  it("acquires again once until is in the past", async () => {
    const first = await acquireGroupTurnLock(CONV_ID);
    expect(first.acquired).toBe(true);
    state.lock = {
      token: first.acquired ? first.token : "stale",
      until: "2000-01-01T00:00:00.000Z",
    };

    const again = await acquireGroupTurnLock(CONV_ID);
    expect(again.acquired).toBe(true);
    if (again.acquired && first.acquired) {
      expect(again.token).not.toBe(first.token);
    }
  });

  it("release with the wrong token is a no-op; the right token clears", async () => {
    const held = await acquireGroupTurnLock(CONV_ID);
    expect(held.acquired).toBe(true);
    if (!held.acquired) return;

    await releaseGroupTurnLock(CONV_ID, "not-the-token");
    expect(state.lock?.token).toBe(held.token);

    const stillBlocked = await acquireGroupTurnLock(CONV_ID);
    expect(stillBlocked).toEqual({ acquired: false });

    await releaseGroupTurnLock(CONV_ID, held.token);
    expect(state.lock).toBeNull();

    const afterClear = await acquireGroupTurnLock(CONV_ID);
    expect(afterClear.acquired).toBe(true);
  });
});

describe("findUnansweredGroupInboundsSince", () => {
  it("returns only inbound rows after the timestamp", async () => {
    const since = "2026-09-11T16:28:06.000Z";
    const later = {
      id: "msg-remy",
      blooioMessageSid: "sid-remy",
      body: "[document: https://bucket.blooio.com/api-attachments/x.vcf (text/vcard)]",
      createdAt: new Date("2026-09-11T16:28:13.000Z"),
      authorActorId: "actor-remy",
    };
    mockFindMany.mockResolvedValueOnce([later]);

    const rows = await findUnansweredGroupInboundsSince(CONV_ID, since);

    expect(rows).toEqual([later]);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: {
        conversationId: CONV_ID,
        direction: "inbound",
        createdAt: { gt: new Date(since) },
      },
      select: {
        id: true,
        blooioMessageSid: true,
        body: true,
        createdAt: true,
        authorActorId: true,
      },
      orderBy: { createdAt: "asc" },
    });
  });

  it("coerces a null body to an empty string", async () => {
    mockFindMany.mockResolvedValueOnce([
      {
        id: "msg-empty",
        blooioMessageSid: null,
        body: null,
        createdAt: new Date("2026-09-11T16:32:38.000Z"),
      },
    ]);

    const rows = await findUnansweredGroupInboundsSince(
      CONV_ID,
      "2026-09-11T16:32:35.000Z",
    );
    expect(rows[0]).toEqual({
      id: "msg-empty",
      blooioMessageSid: null,
      body: "",
      createdAt: new Date("2026-09-11T16:32:38.000Z"),
      authorActorId: null,
    });
  });
});
