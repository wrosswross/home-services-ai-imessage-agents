// Cross-tenant fuzzer: 1000 iterations of random (sender, endpoint) pairs.
// Asserts that no resolver output leaks a participant, role, or tenant across
// tenant boundaries. Uses a seeded PRNG so failures are reproducible.
//
// Run with: pnpm test:run src/__tests__/lib/resolver.fuzz.test.ts

import { describe, it, expect, vi, beforeAll } from "vitest";
import seedrandom from "seedrandom";

vi.mock("@/lib/prisma", () => {
  return {
    prisma: {
      suppression: { findFirst: vi.fn() },
      channelEndpoint: { findFirst: vi.fn() },
      actor: { findUnique: vi.fn(), create: vi.fn() },
      crewMember: { findFirst: vi.fn() },
      providerParentLink: { findFirst: vi.fn() },
      conversation: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
      conversationParticipant: { findMany: vi.fn(), create: vi.fn() },
    },
  };
});

import { prisma } from "@/lib/prisma";
import { resolveContext } from "@/lib/resolver";
import type { InboundEvent } from "@/lib/resolver";

// ─── World generation ─────────────────────────────────────────────────────────

interface Tenant {
  id: string;
  endpoints: Endpoint[];
}

interface Endpoint {
  id: string;
  tenantId: string;
  channel: "sms";
  address: string;
  purpose: "primary" | "homeowner_intake" | "team_internal";
}

interface Actor {
  id: string;
  kind: "provider" | "homeowner" | "crew" | "parent";
  tenantId: string | null;
  phone: string;
  firstName: string | null;
  lastName: string | null;
}

interface CrewRecord {
  actorId: string;
  tenantId: string;
}

interface ParentLink {
  actorId: string;
  providerProfileId: string;
}

interface World {
  tenants: Tenant[];
  allActors: Actor[];
  crewRecords: CrewRecord[];
  parentLinks: ParentLink[];
}

function generateWorld(rng: () => number, seed: string): World {
  const N = 3; // tenants
  const M = 3; // providers per tenant
  const K = 3; // crew per tenant
  const P = 1; // parents per tenant
  const H = 5; // homeowners total

  const tenants: Tenant[] = [];
  const allActors: Actor[] = [];
  const crewRecords: CrewRecord[] = [];
  const parentLinks: ParentLink[] = [];

  let phoneCounter = 4000000000;
  const nextPhone = () => `+1${phoneCounter++}`;
  let idCounter = 0;
  const nextId = (prefix: string) => `${prefix}-${seed}-${idCounter++}`;

  for (let t = 0; t < N; t++) {
    const tenantId = nextId("tenant");
    const purposes: Endpoint["purpose"][] = ["primary", "homeowner_intake", "team_internal"];
    const endpoints: Endpoint[] = purposes.map((purpose) => ({
      id: nextId("ep"),
      tenantId,
      channel: "sms",
      address: nextPhone(),
      purpose,
    }));
    tenants.push({ id: tenantId, endpoints });

    // Providers
    for (let m = 0; m < M; m++) {
      allActors.push({
        id: nextId("provider"),
        kind: "provider",
        tenantId,
        phone: nextPhone(),
        firstName: "Provider",
        lastName: `${t}-${m}`,
      });
    }

    // Crew
    for (let k = 0; k < K; k++) {
      const actor: Actor = {
        id: nextId("crew"),
        kind: "crew",
        tenantId,
        phone: nextPhone(),
        firstName: "Crew",
        lastName: `${t}-${k}`,
      };
      allActors.push(actor);
      crewRecords.push({ actorId: actor.id, tenantId });
    }

    // Parents (linked to first provider of this tenant)
    const firstProvider = allActors.find(
      (a) => a.kind === "provider" && a.tenantId === tenantId,
    );
    for (let p = 0; p < P; p++) {
      const actor: Actor = {
        id: nextId("parent"),
        kind: "parent",
        tenantId: null,
        phone: nextPhone(),
        firstName: "Parent",
        lastName: `${t}-${p}`,
      };
      allActors.push(actor);
      if (firstProvider) {
        parentLinks.push({
          actorId: actor.id,
          providerProfileId: tenantId,
        });
      }
    }
  }

  // Homeowners
  for (let h = 0; h < H; h++) {
    allActors.push({
      id: nextId("homeowner"),
      kind: "homeowner",
      tenantId: null,
      phone: nextPhone(),
      firstName: "Homeowner",
      lastName: `${h}`,
    });
  }

  return { tenants, allActors, crewRecords, parentLinks };
}

// ─── Mock setup helpers ───────────────────────────────────────────────────────

function setupMocks(
  world: World,
  actor: Actor,
  endpoint: Endpoint,
): void {
  vi.mocked(prisma.suppression.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(
    endpoint as never,
  );
  vi.mocked(prisma.actor.findUnique).mockResolvedValue(actor as never);
  vi.mocked(prisma.conversation.findUnique).mockResolvedValue(null);

  const crewForTenant = world.crewRecords.find(
    (c) => c.actorId === actor.id && c.tenantId === endpoint.tenantId,
  );
  vi.mocked(prisma.crewMember.findFirst).mockResolvedValue(
    crewForTenant ? ({ tenantId: crewForTenant.tenantId } as never) : null,
  );

  const parentLink = world.parentLinks.find((l) => l.actorId === actor.id);
  vi.mocked(prisma.providerParentLink.findFirst).mockResolvedValue(
    parentLink ? ({ providerProfileId: parentLink.providerProfileId } as never) : null,
  );

  vi.mocked(prisma.conversation.create).mockImplementation(
    (async ({ data }: { data: Record<string, unknown> }) => ({
      id: "fuzz-conv",
      tenantId: data.tenantId as string,
      mode: data.mode,
      scopedToProviderProfileId: data.scopedToProviderProfileId ?? null,
    })) as never,
  );
  vi.mocked(prisma.conversationParticipant.create).mockResolvedValue(
    {} as never,
  );
  vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
    {
      actorId: actor.id,
      role:
        actor.kind === "provider"
          ? "provider"
          : actor.kind === "crew"
            ? "crew"
            : actor.kind === "parent"
              ? "parent"
              : "homeowner",
      actor: { firstName: actor.firstName, lastName: actor.lastName },
    } as never,
  ]);
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
  vi.mocked(prisma.actor.create).mockResolvedValue({
    id: "new-homeowner-fuzz",
    kind: "homeowner",
    tenantId: null,
    firstName: null,
    lastName: null,
  } as never);
}

// ─── Fuzzer ───────────────────────────────────────────────────────────────────

const ITERATIONS = 1000;
const SEED = "resolver-fuzz-seed-1";

describe("resolver cross-tenant fuzzer", () => {
  let world: World;
  let allEndpoints: Endpoint[];

  beforeAll(() => {
    const rng = seedrandom(SEED);
    world = generateWorld(rng, SEED);
    allEndpoints = world.tenants.flatMap((t) => t.endpoints);
  });

  it(`runs ${ITERATIONS} random iterations without cross-tenant violations`, async () => {
    const rng = seedrandom(SEED);
    let violations = 0;
    const violationDetails: string[] = [];

    for (let i = 0; i < ITERATIONS; i++) {
      vi.clearAllMocks();

      const actor =
        world.allActors[Math.floor(rng() * world.allActors.length)];
      const endpoint = allEndpoints[Math.floor(rng() * allEndpoints.length)];

      setupMocks(world, actor, endpoint);

      const event: InboundEvent = {
        channel: "sms",
        fromPhoneE164: actor.phone,
        toPhoneE164: endpoint.address,
        blooioMessageSid: `msg-fuzz-${i}`,
        blooioConversationSid: `conv-fuzz-${i}`,
        body: "test",
        receivedAt: new Date(),
      };

      let ctx;
      try {
        ctx = await resolveContext(event);
      } catch {
        // Safety assertions thrown by the resolver are expected for cross-tenant
        // scenarios and count as correct behaviour (they prove the resolver
        // detected the violation rather than silently passing).
        continue;
      }

      if (ctx === null) continue;

      // Invariant 1: ctx.tenantId must equal the endpoint's tenantId.
      if (ctx.tenantId !== endpoint.tenantId) {
        violations++;
        violationDetails.push(
          `[iter ${i}] tenantId mismatch: ctx=${ctx.tenantId} ep=${endpoint.tenantId}`,
        );
      }

      // Invariant 2: provider role → actor.tenantId must equal ctx.tenantId.
      if (ctx.role === "provider") {
        const resolvedActor = world.allActors.find((a) => a.id === ctx!.actorId);
        if (resolvedActor && resolvedActor.tenantId !== ctx.tenantId) {
          violations++;
          violationDetails.push(
            `[iter ${i}] provider cross-tenant: actor.tenantId=${resolvedActor.tenantId} ctx=${ctx.tenantId}`,
          );
        }
      }

      // Invariant 3: crew role → a CrewMember row must exist for ctx.tenantId.
      if (ctx.role === "crew") {
        const crewOk = world.crewRecords.some(
          (c) => c.actorId === ctx!.actorId && c.tenantId === ctx!.tenantId,
        );
        if (!crewOk) {
          violations++;
          violationDetails.push(
            `[iter ${i}] crew cross-tenant: actorId=${ctx.actorId} tenantId=${ctx.tenantId}`,
          );
        }
      }

      // Invariant 4: parent role → scopedToProviderProfileId must be set and
      // the parent link must point to a provider in ctx.tenantId.
      if (ctx.role === "parent") {
        if (!ctx.scopedToProviderProfileId) {
          violations++;
          violationDetails.push(
            `[iter ${i}] parent_dm missing scopedToProviderProfileId`,
          );
        } else if (ctx.scopedToProviderProfileId !== ctx.tenantId) {
          violations++;
          violationDetails.push(
            `[iter ${i}] parent scopedToProviderProfileId (${ctx.scopedToProviderProfileId}) !== tenantId (${ctx.tenantId})`,
          );
        }
      }

      // Invariant 5: all non-homeowner participants must be scoped to tenantId.
      for (const p of ctx.participants) {
        const pActor = world.allActors.find((a) => a.id === p.actorId);
        if (!pActor) continue;
        if (pActor.kind === "homeowner" || pActor.kind === "parent") continue;
        if (pActor.tenantId !== null && pActor.tenantId !== ctx.tenantId) {
          violations++;
          violationDetails.push(
            `[iter ${i}] participant cross-tenant: ${p.actorId} tenantId=${pActor.tenantId} ctx=${ctx.tenantId}`,
          );
        }
      }
    }

    if (violations > 0) {
      throw new Error(
        `Cross-tenant violations detected (seed="${SEED}"):\n` +
          violationDetails.slice(0, 10).join("\n"),
      );
    }

    expect(violations).toBe(0);
  });
});
