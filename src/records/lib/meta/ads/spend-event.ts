/** Inngest event that reads one connection's ad spend. Kept apart so the connect path can send it without importing the function. */
export const META_SPEND_FETCH_EVENT = "village/meta-spend.fetch" as const;

/** Queues the first spend fetch (from the connect day) right after a connect. */
export async function queueSpendFetchAfterConnect(connectionId: string): Promise<void> {
  const { inngest } = await import("@/records/inngest/client");
  await inngest.send({
    name: META_SPEND_FETCH_EVENT,
    id: `meta-spend:${connectionId}:connected:${new Date().toISOString().slice(0, 13)}`,
    data: { connectionId, trigger: "connected" },
  });
}
