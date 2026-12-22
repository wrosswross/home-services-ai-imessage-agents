// Sent once onboarding has made the provider's actor, SMS route and
// preferences. Work that arrived before provisioning finished (an owner alert
// for a lead on a brand new account) waits on it instead of being dropped.

export const PROVIDER_READY_EVENT = "comms/provider.ready";

export type ProviderReadyEventData = { tenantId: string };
