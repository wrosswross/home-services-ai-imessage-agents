// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildLoginDialogUrl,
  checkFormLeadsAccess,
  createFormTestLead,
  exchangeCodeForUserToken,
  exchangeForLongLivedUserToken,
  fetchLeadForms,
  fetchManagedPages,
  metaConnectRedirectUri,
  subscribePageToLeadgen,
} from "@/records/lib/meta/connect/graph";
import { META_GRAPH_VERSION } from "@/records/lib/meta/graph-version";

type Handler = (url: string, init: RequestInit | undefined) => { status?: number; body: unknown };

function fakeFetch(handler: Handler) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { status = 200, body } = handler(String(input), init);
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch & { mock: { calls: Array<[string, RequestInit | undefined]> } };
}

const app = { appId: "app1", appSecret: "secret1", configId: "cfg1" };

describe("Graph version", () => {
  it("uses the current Graph API version (v27.0, released Nov 4 2026)", () => {
    expect(META_GRAPH_VERSION).toBe("v27.0");
  });
});

describe("buildLoginDialogUrl", () => {
  it("sends config_id (not scope), a code response, state and the redirect", () => {
    const url = new URL(
      buildLoginDialogUrl({
        appId: "app1",
        configId: "cfg1",
        redirectUri: metaConnectRedirectUri(),
        state: "nonce1",
      }),
    );
    expect(url.origin + url.pathname).toBe(
      `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth`,
    );
    expect(url.searchParams.get("config_id")).toBe("cfg1");
    expect(url.searchParams.get("scope")).toBeNull();
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("nonce1");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://village.example.com/api/meta/connect/callback",
    );
  });
});

describe("metaConnectRedirectUri", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is built from NEXT_PUBLIC_SITE_URL, trailing slash dropped", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://preview.village.example.com/");
    expect(metaConnectRedirectUri()).toBe(
      "https://preview.village.example.com/api/meta/connect/callback",
    );
  });

  it("falls back to the production site, never a request host", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    expect(metaConnectRedirectUri()).toBe("https://village.example.com/api/meta/connect/callback");
  });
});

describe("exchangeCodeForUserToken", () => {
  it("passes the same redirect_uri and never puts the secret in an error", async () => {
    const ok = fakeFetch(() => ({ body: { access_token: "short" } }));
    await expect(
      exchangeCodeForUserToken({ code: "c1", redirectUri: "https://x/cb", app }, ok),
    ).resolves.toBe("short");
    expect(ok.mock.calls[0]![0]).toContain("redirect_uri=https%3A%2F%2Fx%2Fcb");

    const bad = fakeFetch(() => ({
      status: 400,
      body: { error: { code: 100, message: "bad code" } },
    }));
    const err = await exchangeCodeForUserToken(
      { code: "c1", redirectUri: "https://x/cb", app },
      bad,
    ).catch((e: Error) => e);
    expect(String((err as Error).message)).not.toContain("secret1");
  });
});

describe("exchangeForLongLivedUserToken", () => {
  it("returns the token and when it runs out, from expires_in", async () => {
    const now = new Date("2026-12-01T12:00:00Z");
    const ok = fakeFetch(() => ({
      body: { access_token: "long", token_type: "bearer", expires_in: 5183944 },
    }));
    const out = await exchangeForLongLivedUserToken({ userToken: "short", app, now }, ok);
    expect(out).toEqual({ token: "long", expiresAt: new Date(now.getTime() + 5183944 * 1000) });
    expect(ok.mock.calls[0]![0]).toContain("grant_type=fb_exchange_token");

    const noExpiry = fakeFetch(() => ({ body: { access_token: "long" } }));
    await expect(
      exchangeForLongLivedUserToken({ userToken: "short", app, now }, noExpiry),
    ).resolves.toEqual({ token: "long", expiresAt: null });
  });
});

describe("fetchManagedPages", () => {
  it("reads id, name, Page token, tasks and the Instagram username", async () => {
    const f = fakeFetch(() => ({
      body: {
        data: [
          {
            id: "p1",
            name: "Ridgeline Lawn & Wash",
            access_token: "pt1",
            tasks: ["advertise", "MANAGE"],
            instagram_business_account: { username: "ridgeline" },
          },
          { id: "p2", name: "Other", tasks: [] },
        ],
      },
    }));
    const pages = await fetchManagedPages("ut", f);
    expect(pages).toEqual([
      {
        id: "p1",
        name: "Ridgeline Lawn & Wash",
        accessToken: "pt1",
        tasks: ["ADVERTISE", "MANAGE"],
        instagramUsername: "ridgeline",
      },
      { id: "p2", name: "Other", accessToken: null, tasks: [], instagramUsername: null },
    ]);
  });
});

describe("fetchManagedPages without the Instagram field", () => {
  it("lists Pages without usernames when Meta refuses the Instagram field", async () => {
    const f = fakeFetch((url) =>
      url.includes("instagram_business_account")
        ? { status: 400, body: { error: { code: 10, message: "needs instagram_basic" } } }
        : {
            body: {
              data: [{ id: "p1", name: "Ridgeline", access_token: "pt", tasks: ["ADVERTISE"] }],
            },
          },
    );
    const pages = await fetchManagedPages("ut", f);
    expect(pages).toEqual([
      {
        id: "p1",
        name: "Ridgeline",
        accessToken: "pt",
        tasks: ["ADVERTISE"],
        instagramUsername: null,
      },
    ]);
  });
});

describe("subscribePageToLeadgen", () => {
  it("POSTs subscribed_fields=leadgen with the Page token in the body", async () => {
    const f = fakeFetch(() => ({ body: { success: true } }));
    await expect(subscribePageToLeadgen("p1", "pt1", f)).resolves.toBe(true);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toMatch(/\/p1\/subscribed_apps$/);
    expect(init?.method).toBe("POST");
    expect(String(init?.body)).toContain("subscribed_fields=leadgen");
    expect(String(init?.body)).toContain("access_token=pt1");
  });
});

describe("fetchLeadForms", () => {
  it("reads forms, status and questions, following paging", async () => {
    let call = 0;
    const f = fakeFetch(() => {
      call += 1;
      return call === 1
        ? {
            body: {
              data: [
                {
                  id: "f1",
                  name: "Fall cleanup form",
                  status: "ACTIVE",
                  questions: [
                    { key: "full_name", type: "FULL_NAME" },
                    {
                      key: "what_service?",
                      type: "CUSTOM",
                      label: "What service?",
                      options: [{ key: "a", value: "Leaf cleanup" }],
                    },
                  ],
                },
              ],
              paging: { cursors: { after: "cur" }, next: "https://next" },
            },
          }
        : { body: { data: [{ id: "f2", name: "Old", status: "ARCHIVED", questions: [] }] } };
    });
    const forms = await fetchLeadForms("p1", "pt1", f);
    expect(forms.map((x) => [x.id, x.status])).toEqual([
      ["f1", "ACTIVE"],
      ["f2", "ARCHIVED"],
    ]);
    expect(forms[0]!.questions[1]).toEqual({
      key: "what_service?",
      type: "CUSTOM",
      label: "What service?",
      options: [{ key: "a", value: "Leaf cleanup" }],
    });
    expect(f.mock.calls[1]![0]).toContain("after=cur");
  });
});

describe("checkFormLeadsAccess", () => {
  it("granted when one lead can be read", async () => {
    await expect(
      checkFormLeadsAccess(
        "f1",
        "pt",
        fakeFetch(() => ({ body: { data: [] } })),
      ),
    ).resolves.toBe("granted");
  });
  it("missing on a permission error (Leads Access Manager)", async () => {
    const f = fakeFetch(() => ({
      status: 400,
      body: { error: { code: 200, message: "permission" } },
    }));
    await expect(checkFormLeadsAccess("f1", "pt", f)).resolves.toBe("missing");
  });
  it("missing on any other refusal, since Meta documents no code for it", async () => {
    const f = fakeFetch(() => ({
      status: 400,
      body: { error: { code: 100, message: "Unsupported get request" } },
    }));
    await expect(checkFormLeadsAccess("f1", "pt", f)).resolves.toBe("missing");
  });
  it("unknown when Meta is down", async () => {
    const f = fakeFetch(() => ({ status: 503, body: { error: { code: 2 } } }));
    await expect(checkFormLeadsAccess("f1", "pt", f)).resolves.toBe("unknown");
  });
  it("unknown when Meta throttles (a 400 with a rate limit code)", async () => {
    const f = fakeFetch(() => ({ status: 400, body: { error: { code: 17 } } }));
    await expect(checkFormLeadsAccess("f1", "pt", f)).resolves.toBe("unknown");
  });
});

describe("createFormTestLead", () => {
  it("creates one test lead", async () => {
    const f = fakeFetch(() => ({ body: { id: "tl1" } }));
    await expect(createFormTestLead("f1", "pt", f)).resolves.toEqual({ ok: true, leadId: "tl1" });
  });

  it("deletes Village's own earlier test lead and tries once more", async () => {
    let creates = 0;
    const f = fakeFetch((_url, init) => {
      if (init?.method === "POST") {
        creates += 1;
        return creates === 1
          ? { status: 400, body: { error: { code: 100 } } }
          : { body: { id: "tl2" } };
      }
      if (init?.method === "DELETE") return { body: { success: true } };
      return { body: { data: [{ id: "old1" }] } };
    });
    await expect(createFormTestLead("f1", "pt", f)).resolves.toEqual({ ok: true, leadId: "tl2" });
    expect(
      f.mock.calls.some(([url, init]) => init?.method === "DELETE" && url.endsWith("/old1")),
    ).toBe(true);
  });

  it("reports exists when someone else's test lead can't be deleted", async () => {
    const f = fakeFetch((_url, init) => {
      if (init?.method === "POST") return { status: 400, body: { error: { code: 100 } } };
      if (init?.method === "DELETE") return { status: 400, body: { error: { code: 10 } } };
      return { body: { data: [{ id: "theirs" }] } };
    });
    await expect(createFormTestLead("f1", "pt", f)).resolves.toEqual({
      ok: false,
      reason: "exists",
    });
  });
});

describe("fetchFormDisclaimerCheckboxes", () => {
  it("reads the checkboxes from the form's legal content", async () => {
    const { fetchFormDisclaimerCheckboxes } = await import("@/records/lib/meta/connect/graph");
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "f1",
            legal_content: {
              custom_disclaimer: { checkboxes: [{ key: "sms_ok", text: "You can text me" }] },
            },
          }),
        ),
    );
    const out = await fetchFormDisclaimerCheckboxes(
      "f1",
      "t",
      fetchImpl as unknown as typeof fetch,
    );
    expect(out).toEqual([{ key: "sms_ok", text: "You can text me" }]);
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toContain("legal_content");
  });

  it("is null when Meta errors, so the sync keeps what it had", async () => {
    const { fetchFormDisclaimerCheckboxes } = await import("@/records/lib/meta/connect/graph");
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ error: { code: 100 } }), { status: 400 }),
    );
    expect(
      await fetchFormDisclaimerCheckboxes("f1", "t", fetchImpl as unknown as typeof fetch),
    ).toBeNull();
  });
});
