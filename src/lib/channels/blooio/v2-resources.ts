/**
 * Blooio v2 resources we did not wrap yet: contact capabilities, group
 * member list, and native iMessage polls. Host stays backend.blooio.com/v2/api.
 */

import { randomUUID } from "node:crypto";

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  formatBlooioError,
  parseBlooioErrorBody,
} from "@/lib/channels/blooio/send-error";

const BLOOIO_BASE_URL = "https://backend.blooio.com/v2/api";

function baseUrl(): string {
  return env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
}

export type BlooioProtocol = "pending" | "imessage" | "rcs" | "sms" | "unknown";

export type BlooioContactCapabilities = {
  contact: string | null;
  imessage: boolean;
  sms: boolean;
  facetime: boolean;
};

export type BlooioGroupMember = {
  contactId: string | null;
  identifier: string | null;
  name: string | null;
};

export type BlooioSendPollInput = {
  fromPhoneE164: string;
  chatId: string;
  title: string;
  options: string[];
  idempotencyKey?: string;
};

export type BlooioSendPollResult = {
  ok: boolean;
  pollId: string | null;
  error?: string;
};

export function parseBlooioProtocol(value: unknown): BlooioProtocol | undefined {
  if (value === "pending" || value === "imessage" || value === "rcs") {
    return value;
  }
  if (value === "sms" || value === "unknown") return value;
  return undefined;
}

export async function blooioGetContactCapabilities(
  contactId: string,
): Promise<BlooioContactCapabilities | null> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) return null;
  const id = contactId.trim();
  if (!id) return null;

  const url = `${baseUrl()}/contacts/${encodeURIComponent(id)}/capabilities`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);

  try {
    const response = await fetch(url, {
      method: "GET",
      signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    clearTimeout(timeout);
    if (!response.ok) {
      logger.info("blooio.capabilities_failed", {
        status: response.status,
        contactId: id,
      });
      return null;
    }
    const data = (await response.json()) as {
      contact?: string;
      capabilities?: {
        imessage?: boolean;
        sms?: boolean;
        facetime?: boolean;
      };
    };
    return {
      contact: data.contact ?? id,
      imessage: data.capabilities?.imessage === true,
      sms: data.capabilities?.sms === true,
      facetime: data.capabilities?.facetime === true,
    };
  } catch (err) {
    clearTimeout(timeout);
    logger.info("blooio.capabilities_error", {
      contactId: id,
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export async function blooioContactSupportsImessage(
  contactId: string,
): Promise<boolean> {
  const caps = await blooioGetContactCapabilities(contactId);
  return caps?.imessage === true;
}

function memberFromUnknown(row: unknown): BlooioGroupMember | null {
  if (!row || typeof row !== "object") return null;
  const rec = row as Record<string, unknown>;
  const contactId =
    (typeof rec.contact_id === "string" && rec.contact_id) ||
    (typeof rec.id === "string" && rec.id) ||
    null;
  const identifier =
    (typeof rec.identifier === "string" && rec.identifier) ||
    (typeof rec.phone === "string" && rec.phone) ||
    (typeof rec.phone_number === "string" && rec.phone_number) ||
    null;
  const name = typeof rec.name === "string" ? rec.name : null;
  if (!contactId && !identifier) return null;
  return { contactId, identifier, name };
}

export async function blooioListGroupMembers(
  groupId: string,
): Promise<BlooioGroupMember[] | null> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) return null;
  const id = groupId.trim();
  if (!id) return null;

  const url = `${baseUrl()}/groups/${encodeURIComponent(id)}/members`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);

  try {
    const response = await fetch(url, {
      method: "GET",
      signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    clearTimeout(timeout);
    if (!response.ok) {
      logger.warn("blooio.list_group_members_failed", {
        status: response.status,
        groupId: id,
      });
      return null;
    }
    const data = (await response.json()) as unknown;
    const rows = Array.isArray(data)
      ? data
      : data && typeof data === "object" && Array.isArray((data as { data?: unknown }).data)
        ? (data as { data: unknown[] }).data
        : data && typeof data === "object" && Array.isArray((data as { members?: unknown }).members)
          ? (data as { members: unknown[] }).members
          : [];
    return rows
      .map(memberFromUnknown)
      .filter((row): row is BlooioGroupMember => row !== null);
  } catch (err) {
    clearTimeout(timeout);
    logger.warn("blooio.list_group_members_error", {
      groupId: id,
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export async function blooioSendPoll(
  input: BlooioSendPollInput,
): Promise<BlooioSendPollResult> {
  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) {
    return { ok: false, pollId: null, error: "BLOOIO_API_KEY not set" };
  }
  const options = input.options.map((o) => o.trim()).filter(Boolean);
  if (options.length < 2) {
    return { ok: false, pollId: null, error: "poll_needs_two_options" };
  }

  const url = `${baseUrl()}/chats/${encodeURIComponent(input.chatId)}/polls`;
  const idempotencyKey = input.idempotencyKey?.trim() || randomUUID();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-From-Number": input.fromPhoneE164,
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        title: input.title,
        options,
      }),
    });
    clearTimeout(timeout);
    const raw = await response.text().catch(() => "");
    if (!response.ok) {
      const parsed = parseBlooioErrorBody(response.status, raw);
      logger.warn("blooio.poll_send_failed", {
        status: parsed.status,
        code: parsed.code,
      });
      return { ok: false, pollId: null, error: formatBlooioError(parsed) };
    }
    let data: unknown = {};
    try {
      data = raw ? (JSON.parse(raw) as unknown) : {};
    } catch {
      data = {};
    }
    const rec = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    const pollId =
      (typeof rec.poll_id === "string" && rec.poll_id) ||
      (rec.poll && typeof rec.poll === "object" && typeof (rec.poll as { id?: unknown }).id === "string"
        ? (rec.poll as { id: string }).id
        : null);
    return { ok: true, pollId };
  } catch (err) {
    clearTimeout(timeout);
    const isTimeout = err instanceof Error && err.name === "AbortError";
    return {
      ok: false,
      pollId: null,
      error: isTimeout ? "request timed out after 10s" : String(err),
    };
  }
}
