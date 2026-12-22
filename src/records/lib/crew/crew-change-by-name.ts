// Text-message front end for crew changes (Vinny via the comms internal API).
// Over SMS the owner names people and jobs ("mark Alex paid for the Smith
// job"), so this resolves names to ids, never guessing between matches, and
// then runs the same previewCrewChange / applyCrewChange as Claude.
//
// The confirm code is "<issuedAt>-<hmac>": a short HMAC over the tenant, the
// preview digest and when it was issued. The agent passes it back on the
// confirmed call; apply recomputes it from current data, so a confirm only goes
// through for the exact preview the owner saw, and only within 10 minutes.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Prisma } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import { applyCrewChange, previewCrewChange, type CrewChangeRequest } from "@/records/lib/crew/crew-change";
import { customerNameMatches, findJobsForCrewChange } from "@/records/lib/crew/job-crew-schedule";
import type { CrewPaymentMethod } from "@/records/lib/crew/payment-methods";
import { loadEarningsJobs } from "@/records/lib/crew/earnings";
import { crewNameMatches, isPayableWaiting, providerTodayKey } from "@/records/lib/crew/payroll-report";

export type CrewChangeByNameInput = {
  providerProfileId: string;
  action: "mark_paid" | "assign" | "unassign";
  memberName: string;
  /** assign / unassign: the job. mark_paid: optional filter on owed jobs. */
  customerName?: string | null;
  /** YYYY-MM-DD. assign / unassign: the job day. mark_paid: optional filter. */
  date?: string | null;
  jobId?: string | null;
  paymentMethod?: CrewPaymentMethod | null;
  includeWaitingApproval?: boolean;
};

export type CrewChangeByNameResult =
  | { ok: true; stage: "preview"; summary: string; confirmCode: string }
  | { ok: true; stage: "applied"; summary: string; alreadyDone?: boolean }
  | { ok: false; status: number; error: string; choices?: string[] };

/** Same lifetime as the Claude connector's confirmation tokens. */
export const CREW_CONFIRM_TTL_MS = 10 * 60 * 1000;
const CLOCK_SKEW_MS = 60 * 1000;
/** Replays of an applied text confirm live in the MCP idempotency table. */
const REPLAY_TOOL_NAME = "comms_crew_change";

function codeHmac(secret: string, providerProfileId: string, digest: string, issuedAt: number) {
  return createHmac("sha256", secret)
    .update(`crew-change:${providerProfileId}:${digest}:${issuedAt}`)
    .digest("hex")
    .slice(0, 10);
}

export function crewConfirmCode(
  secret: string,
  providerProfileId: string,
  digest: string,
  now = Date.now(),
): string {
  const issuedAt = Math.floor(now / 1000);
  return `${issuedAt.toString(36)}-${codeHmac(secret, providerProfileId, digest, issuedAt)}`;
}

type ParsedCode = { issuedAt: number; mac: string; normalized: string };

function parseCode(code: string): ParsedCode | null {
  const normalized = code.trim().toLowerCase();
  const match = /^([0-9a-z]{1,10})-([0-9a-f]{10})$/.exec(normalized);
  if (!match) return null;
  const issuedAt = Number.parseInt(match[1]!, 36);
  if (!Number.isFinite(issuedAt)) return null;
  return { issuedAt, mac: match[2]!, normalized };
}

function isExpired(parsed: ParsedCode, now: number): boolean {
  const issuedMs = parsed.issuedAt * 1000;
  return now - issuedMs > CREW_CONFIRM_TTL_MS || issuedMs - now > CLOCK_SKEW_MS;
}

function macMatches(expected: string, given: string): boolean {
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Stable 36-char key so a retried confirm replays the payroll approve step. */
function idempotencyKeyFor(digest: string): string {
  const h = createHash("sha256").update(`crew-apply:${digest}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

async function resolveMember(
  providerProfileId: string,
  name: string,
): Promise<{ id: string; name: string } | CrewChangeByNameResult> {
  const active = await prisma.crewMember.findMany({
    where: { providerProfileId, isActive: true },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  // Most specific match wins: full name, then first name, then any part.
  const needle = name.trim().toLowerCase();
  const exact = active.filter((m) => m.name.trim().toLowerCase() === needle);
  const first = active.filter(
    (m) => (m.name.trim().toLowerCase().split(/\s+/)[0] ?? "") === needle,
  );
  const matches =
    exact.length > 0
      ? exact
      : first.length > 0
        ? first
        : active.filter((m) => crewNameMatches(m.name, name));
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0) {
    return {
      ok: false,
      status: 404,
      error: `No active crew member matches "${name}".`,
      choices: active.map((m) => m.name),
    };
  }
  return {
    ok: false,
    status: 409,
    error: `More than one crew member matches "${name}". Which one?`,
    choices: matches.map((m) => m.name),
  };
}

async function buildRequest(
  input: CrewChangeByNameInput,
  memberId: string,
  timezone: string | null,
): Promise<CrewChangeRequest | CrewChangeByNameResult> {
  if (input.action === "mark_paid") {
    const base = {
      kind: "mark_paid" as const,
      crewMemberId: memberId,
      ...(input.paymentMethod ? { paymentMethod: input.paymentMethod } : {}),
      ...(input.includeWaitingApproval ? { includeWaitingApproval: true } : {}),
    };
    const customer = input.customerName?.trim();
    if (!customer && !input.date) return base;

    // Narrow to the owed jobs the owner named, using the same rows payroll uses.
    const todayKey = providerTodayKey(timezone);
    const jobs = await loadEarningsJobs({
      providerProfileId: input.providerProfileId,
      memberIds: [memberId],
      period: {
        fromKey: "2000-01-01",
        toKey: todayKey,
        from: new Date("2000-01-01T00:00:00.000Z"),
        to: new Date(`${todayKey}T23:59:59.999Z`),
      },
      status: "all",
    });
    const payable = jobs.filter(
      (j) =>
        j.payoutStatus === "owed" &&
        j.dispatchStatus !== "declined" &&
        (j.countsTowardOwed || isPayableWaiting(j)) &&
        (!input.date || j.jobDate === input.date),
    );
    // Dispatches only snapshot the customer's first name; match on the job's
    // full customer name when there is one.
    const bookingIds = [...new Set(payable.map((j) => j.bookingId).filter(Boolean))] as string[];
    const bookings =
      customer && bookingIds.length > 0
        ? await prisma.booking.findMany({
            where: { id: { in: bookingIds }, providerProfileId: input.providerProfileId },
            select: { id: true, customerName: true },
          })
        : [];
    const fullNames = new Map(bookings.map((b) => [b.id, b.customerName ?? ""]));
    const picked = payable.filter((j) => {
      if (!customer) return true;
      const full = (j.bookingId && fullNames.get(j.bookingId)) || j.clientFirstName;
      return customerNameMatches(full, customer);
    });
    if (picked.length === 0) {
      return {
        ok: false,
        status: 404,
        error: "No owed jobs match that customer or day for this person.",
      };
    }
    return { ...base, dispatchIds: picked.map((j) => j.dispatchId) };
  }

  const jobs = await findJobsForCrewChange({
    providerProfileId: input.providerProfileId,
    timezone,
    jobId: input.jobId ?? null,
    customerName: input.customerName ?? null,
    dateKey: input.date ?? null,
  });
  if (jobs.length === 0) {
    return {
      ok: false,
      status: 404,
      error: "I couldn't find that job. Give the customer name and the day.",
    };
  }
  if (jobs.length > 1) {
    return {
      ok: false,
      status: 409,
      error: "More than one job matches. Which one?",
      choices: jobs.map((j) => `${j.whenLabel}: ${j.service} for ${j.customerName}`),
    };
  }
  return { kind: input.action, crewMemberId: memberId, jobId: jobs[0]!.jobId };
}

async function findReplay(
  providerProfileId: string,
  code: string,
): Promise<CrewChangeByNameResult | null> {
  const row = await prisma.mcpIdempotencyKey.findUnique({
    where: {
      providerProfileId_toolName_key: { providerProfileId, toolName: REPLAY_TOOL_NAME, key: code },
    },
    select: { result: true },
  });
  const summary = (row?.result as { summary?: unknown } | null)?.summary;
  if (typeof summary !== "string") return null;
  return {
    ok: true,
    stage: "applied",
    alreadyDone: true,
    summary: `Already done, nothing new happened: ${summary}`,
  };
}

async function rememberApplied(providerProfileId: string, code: string, summary: string) {
  try {
    await prisma.mcpIdempotencyKey.create({
      data: {
        providerProfileId,
        toolName: REPLAY_TOOL_NAME,
        key: code,
        result: { summary } as Prisma.InputJsonValue,
      },
    });
  } catch (err) {
    // A concurrent retry stored it first; the result is the same either way.
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
  }
}

export async function runCrewChangeByName(input: {
  request: CrewChangeByNameInput;
  stage: "preview" | "apply";
  confirmCode?: string | null;
  secret: string;
  now?: Date;
}): Promise<CrewChangeByNameResult> {
  const { request } = input;
  const nowMs = (input.now ?? new Date()).getTime();
  const profile = await prisma.providerProfile.findUnique({
    where: { id: request.providerProfileId },
    select: { id: true, userId: true, timezone: true },
  });
  if (!profile) return { ok: false, status: 404, error: "Business not found." };

  let parsed: ParsedCode | null = null;
  if (input.stage === "apply") {
    parsed = input.confirmCode ? parseCode(input.confirmCode) : null;
    if (!parsed) {
      return {
        ok: false,
        status: 400,
        error: "That confirm code isn't valid. Show the owner a new preview first.",
      };
    }
    // A retry after a lost response finds the first result instead of failing
    // on data that already changed.
    const replay = await findReplay(profile.id, parsed.normalized);
    if (replay) return replay;
    if (isExpired(parsed, nowMs)) {
      return {
        ok: false,
        status: 409,
        error: "That preview expired (they last 10 minutes). Show the owner a new preview first.",
      };
    }
  }

  const member = await resolveMember(profile.id, request.memberName);
  if ("ok" in member) return member;

  const built = await buildRequest(request, member.id, profile.timezone);
  if ("ok" in built) return built;

  const preview = await previewCrewChange({
    providerProfileId: profile.id,
    request: built,
    now: input.now,
  });
  if (!preview.ok) return preview;

  if (input.stage === "preview") {
    return {
      ok: true,
      stage: "preview",
      summary: preview.summary,
      confirmCode: crewConfirmCode(input.secret, profile.id, preview.digest, nowMs),
    };
  }

  const code = parsed!;
  const expected = codeHmac(input.secret, profile.id, preview.digest, code.issuedAt);
  if (!macMatches(expected, code.mac)) {
    return {
      ok: false,
      status: 409,
      error:
        "This doesn't match the last preview (something changed, or the code is wrong). Show the owner a new preview first.",
    };
  }

  const applied = await applyCrewChange({
    providerProfileId: profile.id,
    actorUserId: profile.userId,
    request: built,
    expectedDigest: preview.digest,
    idempotencyKey: idempotencyKeyFor(preview.digest),
    now: input.now,
  });
  if (!applied.ok) return applied;
  await rememberApplied(profile.id, code.normalized, applied.summary);
  return { ok: true, stage: "applied", summary: applied.summary };
}
