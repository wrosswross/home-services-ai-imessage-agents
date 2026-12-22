import { describe, expect, it } from "vitest";

import { isWriteToolName } from "@/agents/shared/write-tools";

describe("isWriteToolName", () => {
  it("treats money, calendar, job, payment, and import as writes", () => {
    expect(isWriteToolName("draft_quote")).toBe(true);
    expect(isWriteToolName("send_quote")).toBe(true);
    expect(isWriteToolName("create_invoice")).toBe(true);
    expect(isWriteToolName("send_calendar_invite")).toBe(true);
    expect(isWriteToolName("lock_standing_plan")).toBe(true);
    expect(isWriteToolName("move_booked_job")).toBe(true);
    expect(isWriteToolName("cancel_calendar_invite")).toBe(true);
    expect(isWriteToolName("reschedule_calendar_invite")).toBe(true);
    expect(isWriteToolName("mark_job_status")).toBe(true);
    expect(isWriteToolName("report_job_execution")).toBe(true);
    expect(isWriteToolName("record_payment")).toBe(true);
    expect(isWriteToolName("import_customer_spreadsheet")).toBe(true);
  });

  it("leaves talk and notify tools off the write list", () => {
    expect(isWriteToolName("request_callback")).toBe(false);
    expect(isWriteToolName("get_today_schedule")).toBe(false);
    expect(isWriteToolName("get_provider_service_menu")).toBe(false);
    expect(isWriteToolName("photo_triage")).toBe(false);
    expect(isWriteToolName("record_provider_fact")).toBe(false);
    expect(isWriteToolName("respond_to_quote")).toBe(false);
    expect(isWriteToolName("request_scope_change")).toBe(false);
  });
});
