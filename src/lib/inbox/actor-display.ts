import type { ActorKind } from "@prisma/client";

import { formatContactDisplayName } from "@/lib/inbox/format-display-name";

export type ActorDisplayFields = {
  kind: ActorKind;
  firstName: string | null;
  lastName: string | null;
  phoneE164: string | null;
  email: string | null;
};

export function actorToContactFields(actor: ActorDisplayFields) {
  return {
    firstName: actor.firstName,
    lastName: actor.lastName,
    phoneE164: actor.phoneE164,
    email: actor.email,
  };
}

export function formatActorDisplayName(actor: ActorDisplayFields): {
  displayName: string;
  subtitle: string | null;
} {
  return formatContactDisplayName(actorToContactFields(actor));
}
