import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { villageNotifyConfigured } from "@/lib/provider/notify-village";
import { logger } from "@/lib/logger";

export async function GET() {
  const checks: Record<string, string> = {};

  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.database = "ok";
  } catch (e) {
    checks.database = `error: ${(e as Error).message}`;
  }

  checks.env = env.DATABASE_URL ? "ok" : "missing";
  checks.villageNotify = villageNotifyConfigured() ? "ok" : "disabled";
  if (checks.villageNotify === "disabled") {
    logger.warn("health.village_notify_disabled", {
      hasVillageAppUrl: Boolean(env.VILLAGE_APP_URL?.trim()),
    });
  }

  const blockingOk = checks.database === "ok" && checks.env === "ok";
  return Response.json(
    { status: blockingOk ? "ok" : "degraded", checks },
    { status: blockingOk ? 200 : 503 },
  );
}
