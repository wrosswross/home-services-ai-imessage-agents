// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { getAccess } = vi.hoisted(() => ({ getAccess: vi.fn() }));
vi.mock("@/records/lib/quickbooks/tokens", () => ({ getQboAccess: getAccess }));

import { QboApiError, QboThrottledError, parseQboFault } from "@/records/lib/quickbooks/api";
import {
  listQboCustomers,
  listQboItems,
  saveQboCustomer,
  toQboCustomer,
} from "@/records/lib/quickbooks/entities";

const calls: { url: URL; init?: RequestInit }[] = [];
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

function stub(handler: (url: URL, init?: RequestInit) => Response) {
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ url, init });
      return handler(url, init);
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  getAccess.mockResolvedValue({
    connectionId: "conn1",
    realmId: "9130000000000001",
    environment: "sandbox",
    accessToken: "tok",
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("QuickBooks lists", () => {
  it("pages 1,000 at a time from startposition 1 until a short page, minorversion 75", async () => {
    const page = (n: number, from: number) =>
      Array.from({ length: n }, (_, i) => ({
        Id: String(from + i),
        DisplayName: `C${from + i}`,
        SyncToken: "0",
      }));
    stub((url) => {
      const query = url.searchParams.get("query")!;
      const start = Number(/startposition (\d+)/.exec(query)![1]);
      return json({ QueryResponse: { Customer: start === 1 ? page(1000, 1) : page(3, 1001) } });
    });
    const rows = await listQboCustomers("conn1");
    expect(rows).toHaveLength(1003);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.host).toBe("sandbox-quickbooks.api.intuit.com");
    expect(calls[0]!.url.pathname).toBe("/v3/company/9130000000000001/query");
    expect(calls[0]!.url.searchParams.get("minorversion")).toBe("75");
    expect(calls[0]!.url.searchParams.get("query")).toBe(
      "select * from Customer startposition 1 maxresults 1000",
    );
    expect(calls[1]!.url.searchParams.get("query")).toContain("startposition 1001");
  });

  it("leaves out projects, categories and bundles", async () => {
    expect(toQboCustomer({ Id: "1", DisplayName: "Job", IsProject: true })).toBeNull();
    stub(() =>
      json({
        QueryResponse: {
          Item: [
            { Id: "1", Name: "House wash", Type: "Service" },
            { Id: "2", Name: "Lawn", Type: "Category" },
            { Id: "3", Name: "Bundle", Type: "Group" },
          ],
        },
      }),
    );
    expect((await listQboItems("conn1")).map((i) => i.id)).toEqual(["1"]);
  });
});

describe("QuickBooks writes", () => {
  it("a create is a POST with requestid and a JSON body", async () => {
    stub(() => json({ Customer: { Id: "91", SyncToken: "0", DisplayName: "Omar Haddad" } }));
    const saved = await saveQboCustomer("conn1", { DisplayName: "Omar Haddad" }, "abc123");
    expect(saved).toEqual({ id: "91", syncToken: "0", name: "Omar Haddad" });
    expect(calls[0]!.init?.method).toBe("POST");
    expect(calls[0]!.url.searchParams.get("requestid")).toBe("abc123");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ DisplayName: "Omar Haddad" });
  });

  it("keeps Intuit's Fault code and intuit_tid", async () => {
    stub(() =>
      json(
        {
          Fault: {
            Error: [{ code: "6240", Message: "Duplicate Name Exists Error", Detail: "taken" }],
          },
        },
        400,
        { intuit_tid: "tid-1" },
      ),
    );
    const err = await saveQboCustomer("conn1", { DisplayName: "X" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QboApiError);
    expect(err).toMatchObject({ status: 400, code: "6240", intuitTid: "tid-1", detail: "taken" });
    expect(parseQboFault(null)).toEqual({ code: null, detail: null });
  });

  it("429 throws QboThrottledError with Intuit's wait", async () => {
    stub(() => json({}, 429, { "retry-after": "7" }));
    const err = await saveQboCustomer("conn1", { DisplayName: "X" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QboThrottledError);
    expect((err as QboThrottledError).retryAfterMs).toBe(7000);
  });

  it("a 401 refreshes once through the lease and retries", async () => {
    let n = 0;
    stub(() =>
      ++n === 1 ? json({}, 401) : json({ Customer: { Id: "1", DisplayName: "A", SyncToken: "1" } }),
    );
    await saveQboCustomer("conn1", { DisplayName: "A" });
    expect(getAccess).toHaveBeenLastCalledWith("conn1", { force: true });
    expect(calls).toHaveLength(2);
  });
});
