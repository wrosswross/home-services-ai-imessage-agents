import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { prisma } from "@/records/lib/prisma";
import { readConnectSession } from "@/records/lib/meta/connect/auth";
import { connectPickedPage, listPageChoices } from "@/records/lib/meta/connect/connect-page";
import { listFormRoutes } from "@/records/lib/meta/connect/form-routes";
import { matchedTargets, type QuestionMap } from "@/records/lib/meta/connect/form-match";
import {
  connectCookieOptions,
  META_CONNECT_COOKIE,
  sealConnectSession,
} from "@/records/lib/meta/connect/session";

/**
 * After Meta's sign-in (owner or connector): GET lists the Pages the person
 * can pick; POST checks and connects the picked one. Reads only the encrypted
 * connect cookie; no Page token or user token ever goes to the browser.
 */

export async function GET() {
  const session = await readConnectSession();
  if (!session?.userToken) return NextResponse.json({ error: "Signed out" }, { status: 401 });
  const [pages, provider] = await Promise.all([
    listPageChoices(session).catch(() => null),
    prisma.providerProfile.findUnique({
      where: { id: session.providerProfileId },
      select: { businessName: true, user: { select: { firstName: true } } },
    }),
  ]);
  if (!pages) return NextResponse.json({ error: "Meta did not answer" }, { status: 502 });
  return NextResponse.json({
    mode: session.mode,
    businessName: provider?.businessName?.trim() || null,
    ownerFirstName: provider?.user?.firstName?.trim() || null,
    connectedName: session.metaName,
    pages,
  });
}

const postSchema = z.object({ pageId: z.string().trim().min(1).max(64) });

export async function POST(request: NextRequest) {
  const session = await readConnectSession();
  if (!session?.userToken) return NextResponse.json({ error: "Signed out" }, { status: 401 });
  const parsed = postSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });

  const outcome = await connectPickedPage(session, parsed.data.pageId);
  if (outcome.kind !== "connected") {
    const status = outcome.kind === "missing" ? 200 : outcome.kind === "signed_out" ? 401 : 409;
    return NextResponse.json(
      { result: outcome.kind, check: "check" in outcome ? outcome.check : null },
      { status },
    );
  }

  const forms = await listFormRoutes(outcome.connectionId);
  const response = NextResponse.json({
    result: "connected",
    check: outcome.check,
    forms: forms.map((f) => ({
      formId: f.formId,
      formName: f.formName,
      enabled: f.enabled,
      matched: matchedTargets((f.questionMap ?? {}) as QuestionMap),
    })),
  });
  // The test lead step finds the connection through the cookie.
  response.cookies.set(
    META_CONNECT_COOKIE,
    sealConnectSession({ ...session, connectionId: outcome.connectionId }),
    connectCookieOptions(),
  );
  return response;
}
