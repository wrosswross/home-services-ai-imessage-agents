// Map the owner's words to one of their services by meaning,
// or keep the words as a custom service. Never fall back to the first service
// on the menu.
import { prisma } from "@/records/lib/prisma";

const STOPWORDS = new Set(["a", "an", "and", "the", "of", "for", "to", "service", "services"]);

export type ServiceChoice =
  | { kind: "catalog"; providerServiceId: string; serviceName: string; match: "exact" | "close" }
  | { kind: "custom"; customServiceName: string };

export function serviceTokens(raw: string): string[] {
  return raw
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 0 && !STOPWORDS.has(token))
    .map((token) => (token.length > 3 && token.endsWith("s") ? token.slice(0, -1) : token));
}

/**
 * Pick the one service whose name best overlaps the owner's words. A tie, or
 * no overlap at all, is not confident, so the words become a custom service.
 */
export function chooseService(
  text: string,
  services: Array<{ id: string; name: string }>,
): ServiceChoice {
  const wanted = serviceTokens(text);
  const customServiceName = text.trim().slice(0, 100);
  if (wanted.length === 0) return { kind: "custom", customServiceName };

  const wantedKey = wanted.join(" ");
  const exact = services.filter((service) => serviceTokens(service.name).join(" ") === wantedKey);
  if (exact.length === 1) {
    return {
      kind: "catalog",
      providerServiceId: exact[0]!.id,
      serviceName: exact[0]!.name,
      match: "exact",
    };
  }

  const wantedSet = new Set(wanted);
  const scored = services
    .map((service) => {
      const tokens = serviceTokens(service.name);
      const shared = tokens.filter((token) => wantedSet.has(token)).length;
      // Every word of the service name, or every word the owner said, has to
      // be covered; one shared word out of three is a guess.
      const covers = shared > 0 && (shared === tokens.length || shared === wanted.length);
      return { service, shared, covers };
    })
    .filter((entry) => entry.covers)
    .sort((a, b) => b.shared - a.shared);

  const best = scored[0];
  if (!best || (scored[1] && scored[1].shared === best.shared)) {
    return { kind: "custom", customServiceName };
  }
  return {
    kind: "catalog",
    providerServiceId: best.service.id,
    serviceName: best.service.name,
    match: "close",
  };
}

export async function matchServiceForTenant(
  providerProfileId: string,
  text: string,
): Promise<ServiceChoice> {
  const services = await prisma.providerService.findMany({
    where: { providerProfileId, isActive: true, deletedAt: null },
    select: { id: true, name: true },
    orderBy: { sortOrder: "asc" },
  });
  return chooseService(text, services);
}
