// Tests for public-write.ts: verifies every function includes tenantId,
// tenant guards work, and idempotency logic fires correctly.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const mockQueryRaw = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const mockExecuteRaw = vi.hoisted(() => vi.fn().mockResolvedValue(BigInt(1)));
// $transaction just invokes the callback with a tx client backed by the same
// $queryRaw/$executeRaw mocks, so existing call-order assertions (e.g.
// mockQueryRaw.mock.calls[0]) still hold for code that runs inside a
// transaction: only createInvoice/createInvoiceDraft use $transaction today.
const mockTransaction = vi.hoisted(() =>
  vi.fn(
    async (
      callback: (tx: {
        $queryRaw: typeof mockQueryRaw;
        $executeRaw: typeof mockExecuteRaw;
      }) => unknown,
    ) => callback({ $queryRaw: mockQueryRaw, $executeRaw: mockExecuteRaw }),
  ),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    $executeRaw: mockExecuteRaw,
    $transaction: mockTransaction,
  },
  prismaDirect: {
    $queryRaw: mockQueryRaw,
    $executeRaw: mockExecuteRaw,
    $transaction: mockTransaction,
  },
}));

vi.mock("@/lib/env", () => ({
  env: { APP_URL: "https://test.village.example.com" },
}));

const mockGeocodeAddress = vi.hoisted(() => vi.fn().mockResolvedValue(null));
vi.mock("@/lib/address/geocode-address", () => ({
  geocodeAddress: (...args: unknown[]) => mockGeocodeAddress(...args),
}));

const mockNotifyVillage = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);
vi.mock("@/lib/provider/notify-village", () => ({
  notifyVillage: (...args: unknown[]) => mockNotifyVillage(...args),
}));
const mockRecordVillageInvoicePayment = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ ok: true }),
);
vi.mock("@/lib/provider/record-village-invoice-payment", () => ({
  recordVillageInvoicePayment: (...args: unknown[]) =>
    mockRecordVillageInvoicePayment(...args),
}));

const mockUpdateJob = vi.hoisted(() => vi.fn());
vi.mock("@/lib/village/records-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/village/records-client")>()),
  updateJob: (...args: unknown[]) => mockUpdateJob(...args),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockQueryRaw.mockResolvedValue([]);
  mockExecuteRaw.mockResolvedValue(BigInt(1));
  mockGeocodeAddress.mockResolvedValue(null);
  mockRecordVillageInvoicePayment.mockResolvedValue({ ok: true });
  mockTransaction.mockImplementation(async (callback) =>
    callback({ $queryRaw: mockQueryRaw, $executeRaw: mockExecuteRaw }),
  );
});

import {
  transitionBookingStatus,
  syncCrewDispatchStatus,
  upsertAvailability,
  upsertClientNote,
  updateCrmCustomerNotes,
  addJobExpense,
  markInvoiceSent,
  markInvoicePaidOffline,
  updateCustomerContact,
  resolveProviderServiceForInvite,
  updateBookingScheduledAt,
  respondToQuote,
  commitCustomerImport,
  undoImport,
  lockStandingPlan,
  updateBookedJobPrice,
} from "@/lib/provider/public-write";
import { AutopayChargePendingError } from "@/lib/sending/not-sendable";

const TENANT = "22222222-0000-0000-0001-000000000001";

describe("transitionBookingStatus", () => {
  it("throws when booking does not belong to tenant", async () => {
    mockQueryRaw.mockResolvedValueOnce([]); // SELECT returns nothing
    await expect(
      transitionBookingStatus(TENANT, "booking-id-1", "on_my_way"),
    ).rejects.toThrow("Booking not found or access denied");
  });

  it("updates status and passes tenantId in WHERE clause", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: "booking-1",
        status: "accepted",
        customer_profile_id: null,
        customer_name: null,
        customer_phone: null,
      },
    ]);

    const result = await transitionBookingStatus(
      TENANT,
      "booking-1",
      "on_my_way",
    );
    expect(result.newStatus).toBe("accepted");

    const selectQuery = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(selectQuery.values).toContain(TENANT);
    const updateExec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(updateExec.values).toContain(TENANT);
  });

  it("on_my_way sets Village ETA/dispatch fields without starting work", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: "booking-1",
        status: "accepted",
        customer_profile_id: null,
        customer_name: "Alex Storefront",
        customer_phone: "+14045550001",
      },
    ]);

    const result = await transitionBookingStatus(
      TENANT,
      "booking-1",
      "on_my_way",
    );
    expect(result).toEqual({
      newStatus: "accepted",
      customerFirstName: "Alex Storefront",
      customerPhone: "+14045550001",
    });

    const updateExec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(updateExec.sql).not.toContain("in_progress");
    expect(updateExec.sql).not.toContain("started_at");
    expect(updateExec.sql).toContain("eta_status");
    expect(updateExec.sql).toContain("on_my_way");
    expect(updateExec.sql).toContain("eta_set_at");
    expect(updateExec.sql).toContain("dispatch_status");
    expect(updateExec.sql).toContain("en_route");
    expect(updateExec.sql).toContain("updated_at");
  });

  it("job_start sets in_progress and started_at without ETA fields", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: "booking-1",
        status: "accepted",
        customer_profile_id: null,
        customer_name: null,
        customer_phone: null,
      },
    ]);

    const result = await transitionBookingStatus(TENANT, "booking-1", "job_start");
    expect(result.newStatus).toBe("in_progress");

    const updateExec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(updateExec.sql).toContain("in_progress");
    expect(updateExec.sql).toContain("started_at");
    expect(updateExec.sql).not.toContain("eta_status");
    expect(updateExec.sql).not.toContain("en_route");
  });

  it("job_cancel sets cancelled_by provider and updated_at", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: "booking-1",
        status: "accepted",
        customer_profile_id: null,
        customer_name: null,
        customer_phone: null,
      },
    ]);

    const result = await transitionBookingStatus(
      TENANT,
      "booking-1",
      "job_cancel",
    );
    expect(result.newStatus).toBe("cancelled");

    const updateExec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(updateExec.sql).toContain("cancelled");
    expect(updateExec.sql).toContain("cancelled_at");
    expect(updateExec.sql).toContain("cancelled_by");
    expect(updateExec.sql).toContain("provider");
    expect(updateExec.sql).toContain("updated_at");
  });

  it("job_complete sets completed_at and updated_at", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: "booking-1",
        status: "in_progress",
        customer_profile_id: null,
        customer_name: null,
        customer_phone: null,
      },
    ]);

    const result = await transitionBookingStatus(
      TENANT,
      "booking-1",
      "job_complete",
    );
    expect(result.newStatus).toBe("completed");

    const updateExec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(updateExec.sql).toContain("completed");
    expect(updateExec.sql).toContain("completed_at");
    expect(updateExec.sql).toContain("updated_at");
  });

  it("prefers profile user contact over denormalized booking fields", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([
        {
          id: "booking-1",
          status: "accepted",
          customer_profile_id: "cp-1",
          customer_name: "Denorm Name",
          customer_phone: "+10000000000",
        },
      ])
      .mockResolvedValueOnce([
        { first_name: "Profile", phone: "+14045550999" },
      ]);

    const result = await transitionBookingStatus(
      TENANT,
      "booking-1",
      "on_my_way",
    );
    expect(result.customerFirstName).toBe("Profile");
    expect(result.customerPhone).toBe("+14045550999");
  });
});

// ─── syncCrewDispatchStatus ───────────────────────────────────────────────────

describe("syncCrewDispatchStatus", () => {
  const BOOKING = "bbbbbbbb-0000-0000-0000-000000000001";
  const DISPATCH = "dddddddd-0000-0000-0000-000000000001";
  const CREW = "cccccccc-0000-0000-0000-000000000001";

  it("returns updated: 0 when neither bookingId nor dispatchId provided", async () => {
    const result = await syncCrewDispatchStatus(TENANT, "on_my_way", {});
    expect(result).toEqual({ updated: 0 });
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it("on_my_way sets dispatch_status en_route without starting the crew job", async () => {
    mockExecuteRaw.mockResolvedValueOnce(BigInt(1));
    const result = await syncCrewDispatchStatus(TENANT, "on_my_way", {
      bookingId: BOOKING,
      crewMemberId: CREW,
    });
    expect(result.updated).toBe(1);
    const sql = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.sql).toContain("en_route");
    expect(sql.sql).not.toContain("in_progress");
    expect(sql.sql).not.toContain("started_at");
    expect(sql.values).toContain(TENANT);
    expect(sql.values).toContain(BOOKING);
    expect(sql.values).toContain(CREW);
  });

  it("job_start sets crew_job_status in_progress and started_at", async () => {
    mockExecuteRaw.mockResolvedValueOnce(BigInt(1));
    const result = await syncCrewDispatchStatus(TENANT, "job_start", {
      bookingId: BOOKING,
      crewMemberId: CREW,
    });
    expect(result.updated).toBe(1);
    const sql = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.sql).toContain("in_progress");
    expect(sql.sql).toContain("started_at");
    expect(sql.sql).not.toContain("en_route");
  });

  it("job_complete sets crew_job_status completed and completed_at", async () => {
    mockExecuteRaw.mockResolvedValueOnce(BigInt(2));
    const result = await syncCrewDispatchStatus(TENANT, "job_complete", {
      dispatchId: DISPATCH,
    });
    expect(result.updated).toBe(2);
    const sql = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.sql).toContain("completed");
    expect(sql.sql).toContain("completed_at");
    expect(sql.values).toContain(DISPATCH);
  });
});

// ─── upsertAvailability ───────────────────────────────────────────────────────

describe("upsertAvailability", () => {
  it("passes tenantId and time strings", async () => {
    const { upserted } = await upsertAvailability(TENANT, [
      { dayOfWeek: 1, startTime: "09:00", endTime: "17:00" },
    ]);
    expect(upserted).toBe(1);
    const exec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(exec.values).toContain(TENANT);
    expect(exec.values).toContain("09:00");
    expect(exec.values).toContain("17:00");
  });

  it("inserts id, created_at, and updated_at (parity with dashboard Prisma create)", async () => {
    await upsertAvailability(TENANT, [
      { dayOfWeek: 2, startTime: "08:00", endTime: "12:00" },
    ]);
    expect(mockExecuteRaw).toHaveBeenCalledOnce();
    const exec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(exec.sql).toContain("availability");
    expect(exec.sql).toMatch(/\bid\b/i);
    expect(exec.sql).toMatch(/created_at/i);
    expect(exec.sql).toMatch(/updated_at/i);
    expect(exec.sql).toMatch(/ON CONFLICT/i);
    expect(exec.sql).toMatch(/updated_at\s*=\s*now\(\)/i);
    const uuid = exec.values.find(
      (v) =>
        typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) && v !== TENANT,
    );
    expect(uuid).toBeTruthy();
    // created_at / updated_at bound as ISO timestamptz params on INSERT
    const timestamps = exec.values.filter(
      (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v),
    );
    expect(timestamps.length).toBeGreaterThanOrEqual(2);
  });

  it("throws when startTime >= endTime", async () => {
    await expect(
      upsertAvailability(TENANT, [
        { dayOfWeek: 1, startTime: "17:00", endTime: "09:00" },
      ]),
    ).rejects.toThrow("start must be before end");
  });
});

// ─── upsertClientNote ─────────────────────────────────────────────────────────

describe("upsertClientNote", () => {
  it("appends photo URL to note text when photoUrl is provided", async () => {
    mockQueryRaw.mockResolvedValue([]); // no existing note → INSERT path
    await upsertClientNote(
      TENANT,
      "user-id-1",
      "Gate code 4421",
      "https://example.com/photo.jpg",
    );
    expect(mockExecuteRaw).toHaveBeenCalledOnce();
    const exec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    const noteValue = exec.values.find(
      (v) => typeof v === "string" && v.includes("Gate code 4421"),
    );
    expect(noteValue).toContain("[photo: https://example.com/photo.jpg]");
  });

  it("caps notes to the live client_notes.note column length", async () => {
    mockQueryRaw.mockResolvedValue([]);
    await upsertClientNote(TENANT, "user-id-1", "x".repeat(700), null);
    const exec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    const noteValue = exec.values.find(
      (v) => typeof v === "string" && v.startsWith("x"),
    ) as string;
    expect(noteValue).toHaveLength(500);
  });

  it("returns isNew true when no existing note found", async () => {
    mockQueryRaw.mockResolvedValue([]); // no existing note
    const { isNew } = await upsertClientNote(
      TENANT,
      "user-id-1",
      "new note",
      null,
    );
    expect(isNew).toBe(true);
  });

  it("inserts id, created_at, and updated_at on new client notes", async () => {
    mockQueryRaw.mockResolvedValue([]);
    await upsertClientNote(TENANT, "user-id-1", "Gate code", null);
    const exec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(exec.sql).toMatch(/created_at/i);
    expect(exec.sql).toMatch(/updated_at/i);
    const uuid = exec.values.find(
      (v) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v),
    );
    expect(uuid).toBeTruthy();
  });
});

// ─── updateCrmCustomerNotes ───────────────────────────────────────────────────

describe("updateCrmCustomerNotes", () => {
  it("sets notes when existing is empty (isNew true)", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ notes: null }]);
    const { isNew } = await updateCrmCustomerNotes(
      TENANT,
      "crm-1",
      "Gate code 4421",
    );
    expect(isNew).toBe(true);
    expect(mockExecuteRaw).toHaveBeenCalledOnce();
    const exec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(exec.sql).toMatch(/UPDATE public\.customers/i);
    expect(exec.values).toContain("Gate code 4421");
    expect(exec.values).toContain(TENANT);
    expect(exec.values).toContain("crm-1");
  });

  it("appends with newline when existing note differs", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      { notes: "Imported: prefers mornings" },
    ]);
    const { isNew } = await updateCrmCustomerNotes(
      TENANT,
      "crm-1",
      "Gate code 4421",
    );
    expect(isNew).toBe(false);
    const exec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    const noteValue = exec.values.find(
      (v) => typeof v === "string" && v.includes("Gate code"),
    );
    expect(noteValue).toBe("Imported: prefers mornings\nGate code 4421");
  });

  it("no-ops when existing equals new note", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ notes: "Gate code 4421" }]);
    const { isNew } = await updateCrmCustomerNotes(
      TENANT,
      "crm-1",
      "Gate code 4421",
    );
    expect(isNew).toBe(false);
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it("caps notes to VARCHAR(1000), preferring the newest text", async () => {
    const existing = "a".repeat(900);
    const incoming = "b".repeat(200);
    mockQueryRaw.mockResolvedValueOnce([{ notes: existing }]);
    await updateCrmCustomerNotes(TENANT, "crm-1", incoming);
    const exec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    const noteValue = exec.values.find(
      (v) => typeof v === "string" && v.includes("b"),
    ) as string;
    expect(noteValue.length).toBeLessThanOrEqual(1000);
    expect(noteValue.endsWith(incoming)).toBe(true);
  });

  it("throws when customer is missing for this tenant", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    await expect(
      updateCrmCustomerNotes(TENANT, "missing", "note"),
    ).rejects.toThrow(/not found or access denied/i);
  });
});

// ─── addJobExpense ────────────────────────────────────────────────────────────

describe("addJobExpense", () => {
  it("inserts id, created_at, updated_at, and receipt_file_name (parity with dashboard)", async () => {
    const storagePath = `${TENANT}/eeeeeeee-0000-0000-0000-000000000001/receipt.jpg`;
    const result = await addJobExpense({
      id: "eeeeeeee-0000-0000-0000-000000000001",
      tenantId: TENANT,
      bookingId: null,
      name: "Cleaning solution",
      amountCents: 4599,
      category: "supplies",
      notes: null,
      receiptUrl: storagePath,
      receiptFileName: "receipt.jpg",
      expenseDate: "2026-05-18",
    });
    expect(result.id).toBe("eeeeeeee-0000-0000-0000-000000000001");
    expect(mockExecuteRaw).toHaveBeenCalledOnce();
    const query = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(query.sql).toContain("job_expenses");
    expect(query.sql).toMatch(/receipt_file_name/i);
    expect(query.sql).toMatch(/created_at/i);
    expect(query.sql).toMatch(/updated_at/i);
    expect(query.values).toContain(TENANT);
    expect(query.values).toContain(result.id);
    expect(query.values).toContain(storagePath);
    expect(query.values).toContain("receipt.jpg");
    expect(
      query.values.some(
        (v) => typeof v === "string" && /^https?:\/\//i.test(v),
      ),
    ).toBe(false);
  });

  it("caps expense name and notes to live column lengths", async () => {
    await addJobExpense({
      tenantId: TENANT,
      bookingId: null,
      name: "n".repeat(250),
      amountCents: 1000,
      category: "other",
      notes: "x".repeat(700),
      receiptUrl: null,
      expenseDate: "2026-05-18",
    });
    const query = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    const nameValue = query.values.find(
      (v) => typeof v === "string" && v.startsWith("n"),
    ) as string;
    const noteValue = query.values.find(
      (v) => typeof v === "string" && v.startsWith("x"),
    ) as string;
    expect(nameValue).toHaveLength(200);
    expect(noteValue).toHaveLength(500);
  });

  it("throws when bookingId doesn't belong to tenant", async () => {
    // Default mock already returns []; booking check finds nothing → throws.
    // (beforeEach sets mockQueryRaw.mockResolvedValue([]))
    await expect(
      addJobExpense({
        tenantId: TENANT,
        bookingId: "88888888-0000-0000-0001-000000000001",
        name: "Test",
        amountCents: 1000,
        category: "other",
        notes: null,
        receiptUrl: null,
        expenseDate: "2026-05-18",
      }),
    ).rejects.toThrow();
  });
});

// ─── markInvoiceSent ──────────────────────────────────────────────────────────

describe("markInvoiceSent", () => {
  const INVOICE_ID = "iiiiiiii-0000-0000-0000-000000000001";

  it("refuses to mark sent when invoice has no email and no phone", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: INVOICE_ID,
        invoice_number: "INV-0001",
        token: "tok",
        status: "draft",
        customer_name: "No Contact",
        customer_email: null,
        customer_phone: null,
        customer_address: null,
        total_cents: 1000,
        notes: null,
        sent_at: null,
        paid_at: null,
        pp_business_name: "Pro",
        pp_phone: null,
      },
    ]);

    await expect(markInvoiceSent(TENANT, INVOICE_ID)).rejects.toThrow(
      /FAILED:.*no customer email or phone/i,
    );
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  // An autopay visit went out as a payable invoice by email.
  for (const autopayStatus of ["scheduled", "processing"]) {
    it(`refuses to mark sent while autopay is ${autopayStatus} (the receipt is the one message)`, async () => {
      mockQueryRaw.mockResolvedValueOnce([
        {
          id: INVOICE_ID,
          invoice_number: "VLG-0039",
          token: "tok",
          status: "draft",
          customer_name: "Email Only",
          customer_email: "owner@example.com",
          customer_phone: null,
          customer_address: null,
          total_cents: 100,
          notes: null,
          sent_at: null,
          paid_at: null,
          autopay_status: autopayStatus,
          pp_business_name: "Pro",
          pp_phone: null,
        },
      ]);

      const err = await markInvoiceSent(TENANT, INVOICE_ID).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AutopayChargePendingError);
      expect((err as Error).message).toContain("card on file");
      expect((err as Error).message).not.toContain("\u2014");
      expect(mockExecuteRaw).not.toHaveBeenCalled();
    });
  }

  // Declined, next try days away. The visit is payable, so it can go out.
  it("marks sent a visit waiting to retry after a decline", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([
        {
          id: INVOICE_ID,
          invoice_number: "VLG-0039",
          token: "tok",
          status: "draft",
          customer_name: "Priya",
          customer_email: "priya@example.com",
          customer_phone: null,
          customer_address: null,
          total_cents: 4000,
          notes: null,
          sent_at: null,
          paid_at: null,
          autopay_status: "scheduled",
          autopay_attempt_count: 1,
          autopay_next_attempt_at: new Date(Date.now() + 2 * 86_400_000),
          autopay_last_decline_code: "insufficient_funds",
          pp_business_name: "Pro",
          pp_phone: null,
        },
      ])
      .mockResolvedValueOnce([
        { name: "Mow", unit_price_cents: 4000, quantity: 1, unit_label: null, line_total_cents: 4000 },
      ]);

    const result = await markInvoiceSent(TENANT, INVOICE_ID);
    expect(result.status).toBe("sent");
    expect(mockExecuteRaw).toHaveBeenCalledOnce();
  });

  it("marks sent and returns stored email when reachable", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([
        {
          id: INVOICE_ID,
          invoice_number: "INV-0001",
          token: "tok",
          status: "draft",
          customer_name: "Priya",
          customer_email: "priya@example.com",
          customer_phone: null,
          customer_address: null,
          total_cents: 5000,
          notes: null,
          sent_at: null,
          paid_at: null,
          pp_business_name: "Pro",
          pp_phone: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          name: "Wash",
          unit_price_cents: 5000,
          quantity: 1,
          unit_label: null,
          line_total_cents: 5000,
        },
      ]);

    const result = await markInvoiceSent(TENANT, INVOICE_ID);
    expect(result.status).toBe("sent");
    expect(result.customerEmail).toBe("priya@example.com");
    expect(mockExecuteRaw).toHaveBeenCalledOnce();
  });

  it("promotes an already-paid receipt through the Village owner", async () => {
    const paidAt = new Date("2026-08-24T14:00:00.000Z");
    mockQueryRaw
      .mockResolvedValueOnce([
        {
          id: INVOICE_ID,
          invoice_number: "INV-0001",
          token: "tok",
          status: "draft",
          customer_name: "Priya",
          customer_email: "priya@example.com",
          customer_phone: null,
          customer_address: null,
          total_cents: 5000,
          notes: null,
          sent_at: null,
          paid_at: paidAt,
          pp_business_name: "Pro",
          pp_phone: null,
        },
      ])
      .mockResolvedValueOnce([]);

    const result = await markInvoiceSent(TENANT, INVOICE_ID);

    expect(result.status).toBe("paid");
    expect(mockRecordVillageInvoicePayment).toHaveBeenCalledWith({
      tenantId: TENANT,
      invoiceId: INVOICE_ID,
      allowPreparedReceipt: true,
    });
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it("promotes an already-paid receipt locally when the Village owner API is not configured", async () => {
    const paidAt = new Date("2026-09-03T19:51:24.878Z");
    mockRecordVillageInvoicePayment.mockResolvedValueOnce({
      ok: false,
      status: 503,
      error: "Village payment API is not configured",
    });
    mockQueryRaw
      .mockResolvedValueOnce([
        {
          id: INVOICE_ID,
          invoice_number: "INV-0024",
          token: "tok-receipt",
          status: "draft",
          customer_name: "Tara",
          customer_email: null,
          customer_phone: "+15611000001",
          customer_address: null,
          total_cents: 25000,
          notes: null,
          sent_at: null,
          paid_at: paidAt,
          pp_business_name: "Haul Away Co",
          pp_phone: null,
        },
      ])
      .mockResolvedValueOnce([]);

    const result = await markInvoiceSent(TENANT, INVOICE_ID);

    expect(result.status).toBe("paid");
    expect(mockExecuteRaw).toHaveBeenCalledOnce();
  });

  it("promotes an already-paid receipt locally when Village is configured but unavailable", async () => {
    mockRecordVillageInvoicePayment.mockResolvedValueOnce({
      ok: false,
      status: 502,
      error: "Village payment API is unavailable",
    });
    mockQueryRaw
      .mockResolvedValueOnce([
        {
          id: INVOICE_ID,
          invoice_number: "INV-0024",
          token: "tok-receipt",
          status: "draft",
          customer_name: "Tara",
          customer_email: null,
          customer_phone: "+15611000001",
          customer_address: null,
          total_cents: 25000,
          notes: null,
          sent_at: null,
          paid_at: new Date("2026-09-03T19:51:24.878Z"),
          pp_business_name: "Haul Away Co",
          pp_phone: null,
        },
      ])
      .mockResolvedValueOnce([]);

    const result = await markInvoiceSent(TENANT, INVOICE_ID);

    expect(result.status).toBe("paid");
    expect(mockExecuteRaw).toHaveBeenCalledOnce();
  });
});

describe("markInvoicePaidOffline", () => {
  const INVOICE_ID = "11111111-1111-4111-8111-111111111111";

  it("routes the public payment write through Village", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: INVOICE_ID,
        status: "sent",
        invoice_number: "INV-0018",
        token: "tok-18",
        customer_name: "Tara",
        total_cents: 13000,
      },
    ]);

    const result = await markInvoicePaidOffline(TENANT, INVOICE_ID);

    expect(result).toMatchObject({ ok: true, id: INVOICE_ID });
    expect(mockRecordVillageInvoicePayment).toHaveBeenCalledWith({
      tenantId: TENANT,
      invoiceId: INVOICE_ID,
    });
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it("does not claim success when the Village owner API fails", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: INVOICE_ID,
        status: "sent",
        invoice_number: "INV-0018",
        token: "tok-18",
        customer_name: "Tara",
        total_cents: 13000,
      },
    ]);
    mockRecordVillageInvoicePayment.mockResolvedValueOnce({
      ok: false,
      status: 502,
      error: "unavailable",
    });

    await expect(markInvoicePaidOffline(TENANT, INVOICE_ID)).resolves.toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

// ─── updateCustomerContact ────────────────────────────────────────────────────

describe("updateCustomerContact", () => {
  const CRM_ID = "cccccccc-0000-0000-0000-000000000001";

  it("updates CRM email/phone and re-hydrates draft invoices and quotes", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([
        { id: CRM_ID, name: "Priya Shah", email: null, phone: null },
      ])
      .mockResolvedValueOnce([
        { email: "priya@example.com", phone: "+14045550101" },
      ]);
    mockExecuteRaw
      .mockResolvedValueOnce(BigInt(1)) // customers UPDATE
      .mockResolvedValueOnce(BigInt(2)) // invoices UPDATE
      .mockResolvedValueOnce(BigInt(1)); // quotes UPDATE

    const result = await updateCustomerContact({
      tenantId: TENANT,
      customerId: CRM_ID,
      email: "priya@example.com",
      phone: "+14045550101",
    });

    expect(result.customerId).toBe(CRM_ID);
    expect(result.email).toBe("priya@example.com");
    expect(result.draftsUpdated).toBe(3);
    expect(mockExecuteRaw).toHaveBeenCalledTimes(3);

    const invoiceUpdate = mockExecuteRaw.mock.calls[1]![0] as Prisma.Sql;
    const quoteUpdate = mockExecuteRaw.mock.calls[2]![0] as Prisma.Sql;
    expect(invoiceUpdate.sql).toContain("public.invoices");
    expect(quoteUpdate.sql).toContain("public.quotes");
  });
});

// ─── createBookingFromInvite / updateBookingScheduledAt ───────────────────────


describe("resolveProviderServiceForInvite", () => {
  it("only considers active, non-deleted services", async () => {
    mockQueryRaw.mockResolvedValue([]);

    await resolveProviderServiceForInvite(TENANT, "Lawn care");

    expect(mockQueryRaw).toHaveBeenCalledTimes(2);
    for (const call of mockQueryRaw.mock.calls) {
      const query = call[0] as Prisma.Sql;
      expect(query.sql).toContain("is_active = true");
      expect(query.sql).toContain("deleted_at IS NULL");
    }
  });

  it("returns the provider's single active service", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      { id: "svc-only", service_category_id: "cat-1" },
    ]);

    await expect(resolveProviderServiceForInvite(TENANT, null)).resolves.toEqual({
      id: "svc-only",
      categoryId: "cat-1",
    });
  });

  it("never picks an arbitrary one of several active services", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      { id: "svc-a", service_category_id: "cat-1" },
      { id: "svc-b", service_category_id: "cat-2" },
    ]);

    await expect(resolveProviderServiceForInvite(TENANT, null)).resolves.toEqual({
      id: null,
      categoryId: null,
    });
  });

  it("does not fall back past a missed hint when asked for the hint only", async () => {
    mockQueryRaw.mockResolvedValue([]);

    await resolveProviderServiceForInvite(TENANT, "Gutters", { hintOnly: true });

    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
  });
});

// ─── respondToQuote ───────────────────────────────────────────────────────────

describe("respondToQuote", () => {
  const QUOTE_ID = "aaaaaaaa-1111-0000-0000-000000000001";

  it("returns null when neither phone nor email is provided", async () => {
    const result = await respondToQuote({
      tenantId: TENANT,
      response: "declined",
    });
    expect(result).toBeNull();
    expect(mockQueryRaw).not.toHaveBeenCalled();
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it("returns null when no sent/viewed quote matches the contact", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    const result = await respondToQuote({
      tenantId: TENANT,
      response: "declined",
      customerPhone: "+14045550101",
    });
    expect(result).toBeNull();
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it("updates quote status to declined and notifies the provider by phone match", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: QUOTE_ID,
        customer_name: "Priya Shah",
        total_cents: 15000,
        user_id: "user-1",
      },
    ]);

    const result = await respondToQuote({
      tenantId: TENANT,
      response: "declined",
      customerPhone: "+14045550101",
    });

    expect(result).toEqual({
      id: QUOTE_ID,
      customerName: "Priya Shah",
      totalCents: 15000,
      status: "declined",
    });

    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
    const updateExec = mockExecuteRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(updateExec.sql).toContain("UPDATE public.quotes");
    expect(updateExec.sql).toContain("responded_at");
    expect(updateExec.values).toContain("declined");
    expect(updateExec.values).toContain(QUOTE_ID);
    expect(updateExec.values).toContain(TENANT);

    expect(mockNotifyVillage).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        type: "quote_declined",
        data: { quote_id: QUOTE_ID },
      }),
    );
  });

  it("matches by email (case-insensitive) and records acceptance", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: QUOTE_ID,
        customer_name: "Priya Shah",
        total_cents: 29900,
        user_id: "user-1",
      },
    ]);

    const result = await respondToQuote({
      tenantId: TENANT,
      response: "accepted",
      customerEmail: "Priya@Example.com",
    });

    expect(result?.status).toBe("accepted");
    const selectQuery = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(selectQuery.values).toContain("priya@example.com");
    expect(mockNotifyVillage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "quote_accepted" }),
    );
  });

  it("still returns the status update when Village notify fails", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: QUOTE_ID,
        customer_name: "Priya Shah",
        total_cents: 15000,
        user_id: "user-1",
      },
    ]);
    mockNotifyVillage.mockRejectedValueOnce(new Error("notify failed"));

    const result = await respondToQuote({
      tenantId: TENANT,
      response: "accepted",
      customerPhone: "+14045550101",
    });

    expect(result?.status).toBe("accepted");
  });

  it("still notifies Village when the quote row has no linked user_id", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: QUOTE_ID,
        customer_name: "Priya Shah",
        total_cents: 15000,
        user_id: null,
      },
    ]);

    await respondToQuote({
      tenantId: TENANT,
      response: "declined",
      customerPhone: "+14045550101",
    });

    expect(mockExecuteRaw).toHaveBeenCalledOnce();
    expect(mockNotifyVillage).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT, type: "quote_declined" }),
    );
  });
});

// ─── commitCustomerImport / undoImport ────────────────────────────────────────

describe("commitCustomerImport", () => {
  it("runs on prismaDirect.$transaction (not the pooler client)", async () => {
    // Offering lookup + any leftover queries → return a fake offering id.
    mockQueryRaw.mockResolvedValue([{ id: "offering-1" }]);

    const result = await commitCustomerImport({
      tenantId: TENANT,
      filename: "customers.xlsx",
      customers: [
        {
          action: "create",
          existingCustomerId: null,
          name: "Ada Lovelace",
          phone: "+14045551212",
          email: null,
          address: null,
          city: null,
          state: null,
          zip: null,
          notes: null,
          jobDateIso: null,
          revenueTotalCents: 25000,
          revenueByServiceLine: [],
        },
      ],
    });

    expect(mockTransaction).toHaveBeenCalled();
    expect(result.customersCreated).toBe(1);
    expect(result.bookingsCreated).toBe(1);
    expect(result.customersMerged).toBe(0);

    // Batch insert, customer insert, booking insert, batch counts update.
    const sqls = mockExecuteRaw.mock.calls.map((c) => (c[0] as Prisma.Sql).sql);
    expect(
      sqls.some((s) => s.includes("INSERT INTO public.import_batches")),
    ).toBe(true);
    expect(sqls.some((s) => s.includes("INSERT INTO public.customers"))).toBe(
      true,
    );
    expect(sqls.some((s) => s.includes("INSERT INTO public.bookings"))).toBe(
      true,
    );
  });

  it("truncates phone/zip before insert so VarChar columns never overflow", async () => {
    mockQueryRaw.mockResolvedValue([{ id: "offering-1" }]);

    await commitCustomerImport({
      tenantId: TENANT,
      filename: "customers.xlsx",
      customers: [
        {
          action: "create",
          existingCustomerId: null,
          name: "Long Phone Person",
          phone: "+1 (404) 555-1212 ext 99999",
          email: null,
          address: null,
          city: null,
          state: null,
          zip: "30309-12345-EXTRA",
          notes: null,
          jobDateIso: "2026-01-15",
          revenueTotalCents: 10000,
          revenueByServiceLine: [],
        },
      ],
    });

    const customerInsert = mockExecuteRaw.mock.calls
      .map((c) => c[0] as Prisma.Sql)
      .find((q) => q.sql.includes("INSERT INTO public.customers"));
    expect(customerInsert).toBeDefined();
    // Normalized phone is digits with optional +, capped at 20.
    expect(customerInsert!.values).toContain("+1404555121299999");
    // Zip capped at 10.
    expect(customerInsert!.values).toContain("30309-1234");
  });

  it("merges into an existing customer without creating a new row", async () => {
    mockQueryRaw.mockResolvedValue([{ id: "offering-1" }]);
    const existingId = "aaaaaaaa-0000-0000-0000-000000000001";

    const result = await commitCustomerImport({
      tenantId: TENANT,
      filename: "customers.xlsx",
      customers: [
        {
          action: "merge",
          existingCustomerId: existingId,
          name: "Existing Customer",
          phone: "+14045559999",
          email: "a@example.com",
          address: null,
          city: null,
          state: null,
          zip: null,
          notes: "imported note",
          jobDateIso: null,
          revenueTotalCents: 0,
          revenueByServiceLine: [],
        },
      ],
    });

    expect(result.customersCreated).toBe(0);
    expect(result.customersMerged).toBe(1);
    expect(result.bookingsCreated).toBe(0);
    const sqls = mockExecuteRaw.mock.calls.map((c) => (c[0] as Prisma.Sql).sql);
    expect(sqls.some((s) => s.includes("UPDATE public.customers"))).toBe(true);
    expect(sqls.some((s) => s.includes("INSERT INTO public.customers"))).toBe(
      false,
    );
  });

  it("writes geocoded coords onto imported booking inserts", async () => {
    mockQueryRaw.mockResolvedValue([{ id: "offering-1" }]);
    mockGeocodeAddress.mockResolvedValue({
      latitude: 33.78,
      longitude: -84.29,
    });

    await commitCustomerImport({
      tenantId: TENANT,
      filename: "customers.xlsx",
      customers: [
        {
          action: "create",
          existingCustomerId: null,
          name: "Ada Lovelace",
          phone: "+14045551212",
          email: null,
          address: "58 Druid Hills Rd NE",
          city: "Decatur",
          state: "GA",
          zip: "30033",
          notes: null,
          jobDateIso: "2026-01-15",
          revenueTotalCents: 25000,
          revenueByServiceLine: [],
        },
      ],
    });

    expect(mockGeocodeAddress).toHaveBeenCalledWith({
      addressLine1: "58 Druid Hills Rd NE",
      city: "Decatur",
      state: "GA",
      zip: "30033",
    });
    const bookingInsert = mockExecuteRaw.mock.calls
      .map((c) => c[0] as Prisma.Sql)
      .find((q) => q.sql.includes("INSERT INTO public.bookings"));
    expect(bookingInsert).toBeDefined();
    expect(bookingInsert!.values).toContain(33.78);
    expect(bookingInsert!.values).toContain(-84.29);
  });
});

describe("lockStandingPlan", () => {
  it("writes geocoded coords onto the standing-plan booking insert", async () => {
    const serviceId = "aaaaaaaa-0000-0000-0000-000000000011";
    const offeringId = "bbbbbbbb-0000-0000-0000-000000000022";
    mockQueryRaw
      .mockResolvedValueOnce([
        {
          id: "cccccccc-0000-0000-0000-000000000033",
          name: "Karen Williams",
          phone: "+14045550101",
          email: "karen@example.com",
        },
      ])
      .mockResolvedValueOnce([{ id: "dddddddd-0000-0000-0000-000000000044" }])
      .mockResolvedValueOnce([
        {
          id: serviceId,
          service_category_id: "eeeeeeee-0000-0000-0000-000000000055",
        },
      ])
      .mockResolvedValueOnce([{ id: offeringId }]);
    mockGeocodeAddress.mockResolvedValueOnce({
      latitude: 33.749,
      longitude: -84.388,
    });

    const result = await lockStandingPlan({
      tenantId: TENANT,
      customerName: "Karen Williams",
      dayOfWeek: 1,
      startMinuteOfDay: 9 * 60,
      endMinuteOfDay: 11 * 60 + 30,
      months: 6,
      priceCents: 29900,
      serviceName: "House wash",
    });

    expect(result.bookingId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(mockGeocodeAddress).toHaveBeenCalledWith({
      addressLine1: "142 Maple Ave",
      city: "Atlanta",
      state: "GA",
      zip: "30308",
    });
    const bookingInsert = mockExecuteRaw.mock.calls
      .map((c) => c[0] as Prisma.Sql)
      .find((q) => q.sql.includes("INSERT INTO public.bookings"));
    expect(bookingInsert).toBeDefined();
    expect(bookingInsert!.values).toContain(33.749);
    expect(bookingInsert!.values).toContain(-84.388);
  });
});

describe("undoImport", () => {
  it("deletes untagged import rows and the batch when nothing remains", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([{ id: "b1" }]) // deleted bookings
      .mockResolvedValueOnce([{ n: 0 }]) // kept bookings
      .mockResolvedValueOnce([{ id: "c1" }]) // deleted customers
      .mockResolvedValueOnce([{ n: 0 }]); // kept customers

    const result = await undoImport(
      TENANT,
      "bbbbbbbb-0000-0000-0000-000000000001",
    );

    expect(result).toEqual({
      bookingsDeleted: 1,
      bookingsKept: 0,
      customersDeleted: 1,
      customersKept: 0,
    });
    expect(mockTransaction).toHaveBeenCalled();
    const sqls = mockExecuteRaw.mock.calls.map((c) => (c[0] as Prisma.Sql).sql);
    expect(
      sqls.some((s) => s.includes("DELETE FROM public.import_batches")),
    ).toBe(true);
  });
});

// ─── Job edits go through Village ────────────────────────

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  scheduledAt: "2026-11-11T10:00:00.000Z",
  durationMin: 120,
  serviceName: "Moving Help",
  providerServiceId: null,
  priceCents: 25000,
  address: { line1: "—", line2: null, city: "—", state: "—", zip: "00000" },
  ...overrides,
});

function jobUpdated(before = snapshot(), after = snapshot()) {
  return {
    ok: true,
    status: 200,
    replayed: false,
    job: { bookingId: "b1", before, after, changed: [], calendarVisible: true, reason: null, jobDays: [] },
  };
}

describe("updateBookingScheduledAt", () => {
  it("asks Village to move the job and writes nothing itself", async () => {
    mockUpdateJob.mockResolvedValue(jobUpdated());
    await updateBookingScheduledAt(TENANT, "b1", new Date("2026-11-18T11:00:00.000Z"), {
      durationMinutes: 90,
    });
    expect(mockUpdateJob).toHaveBeenCalledWith(
      TENANT,
      "b1",
      { scheduledAt: "2026-11-18T11:00:00.000Z", durationMin: 90 },
      expect.stringMatching(/^comms:jobs\.move:/),
    );
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it("throws Village's question as the message when it asks first", async () => {
    mockUpdateJob.mockResolvedValue({
      ok: false,
      status: 422,
      code: "needs_confirmation",
      error: "Check these details with the owner first",
      body: { issues: [{ code: "night", message: "x" }] },
    });
    await expect(
      updateBookingScheduledAt(TENANT, "b1", new Date("2026-11-18T22:00:00.000Z")),
    ).rejects.toThrow(/ASK FIRST/);
  });
});

describe("updateBookedJobPrice", () => {
  it("sets the price through Village and reports the old one", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: "b1",
        scheduled_at: new Date("2026-11-11T10:00:00.000Z"),
        estimated_duration_min: 120,
        customer_name: "Georgia",
      },
    ]);
    mockUpdateJob.mockResolvedValue(jobUpdated(snapshot({ priceCents: 25000 }), snapshot({ priceCents: 31000 })));
    const out = await updateBookedJobPrice({ tenantId: TENANT, customerName: "Georgia", amountCents: 31000 });
    expect(mockUpdateJob).toHaveBeenCalledWith(TENANT, "b1", { priceCents: 31000 }, expect.any(String));
    expect(out.previousAmountCents).toBe(25000);
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });
});
