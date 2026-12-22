// Provider IDs
export const ATL_SHINE_TENANT_ID = "eeeeeeee-e0a1-0001-0001-000000000001";
export const BRIGHT_VIEW_TENANT_ID = "eeeeeeee-e0a1-0001-0002-000000000001";

// Provider user IDs
export const MIKE_USER_ID = "eeeeeeee-e0a1-0001-0001-000000000011";
export const SARAH_USER_ID = "eeeeeeee-e0a1-0001-0002-000000000011";

// Provider actor IDs
export const MIKE_ACTOR_ID = "eeeeeeee-e0a1-0005-0001-000000000001";
export const SARAH_ACTOR_ID = "eeeeeeee-e0a1-0005-0002-000000000001";

// Crew
export const JAKE_ACTOR_ID = "eeeeeeee-e0a1-0002-0001-000000000001";
/** Jake's 1:1 crew_dm thread (dispatch SMS reply path). */
export const JAKE_CREW_DM_CONV_ID = "eeeeeeee-e0a1-c000-0050-000000000001";

// Parent
export const MARIA_ACTOR_ID = "eeeeeeee-e0a1-0007-0001-000000000001";

// Customer user + actor IDs (userId matches scripts/seed-eval.ts)
export const KAREN_USER_ID = "eeeeeeee-e0a1-0003-0001-000000000001";
export const KAREN_ACTOR_ID = "eeeeeeee-e0a1-0004-0001-000000000001";
export const JOHN_ACTOR_ID = "eeeeeeee-e0a1-0004-0002-000000000001";
export const LISA_ACTOR_ID = "eeeeeeee-e0a1-0004-0003-000000000001";
export const DAVID_ACTOR_ID = "eeeeeeee-e0a1-0004-0004-000000000001";
export const DAVID_USER_ID = "eeeeeeee-e0a1-0003-0004-000000000001";
export const AMY_ACTOR_ID = "eeeeeeee-e0a1-0004-0005-000000000001";

// AI actor
export const AI_ACTOR_ID = "eeeeeeee-e0a1-0006-0001-000000000001";

// Conversation IDs
export const KAREN_ATL_CONV_ID = "eeeeeeee-e0a1-c000-0001-000000000001";
export const JOHN_ATL_CONV_ID = "eeeeeeee-e0a1-c000-0002-000000000001";
export const AMY_ATL_CONV_ID = "eeeeeeee-e0a1-c000-0003-000000000001";
export const AMY_BV_CONV_ID = "eeeeeeee-e0a1-c000-0004-000000000001";
export const MIKE_PROVIDER_CONV_ID = "eeeeeeee-e0a1-c000-0005-000000000001";
export const SARAH_PROVIDER_CONV_ID = "eeeeeeee-e0a1-c000-0006-000000000001";
export const LISA_UNLINKED_CONV_ID = "eeeeeeee-e0a1-c000-0007-000000000001";
export const MARIA_PARENT_CONV_ID = "eeeeeeee-e0a1-c000-0008-000000000001";
export const CUSTOMER_GROUP_CONV_ID = "eeeeeeee-e0a1-c000-0009-000000000001";
export const TEAM_GROUP_CONV_ID = "eeeeeeee-e0a1-c000-0010-000000000001";

// Dedicated clean conversations for Karen scenarios requiring zero prior context
export const KAREN_COLD_INBOUND_CONV_ID = "eeeeeeee-e0a1-c000-0011-000000000001";
export const KAREN_PHOTO_CONV_ID = "eeeeeeee-e0a1-c000-0012-000000000001";
export const KAREN_VAGUE_CONV_ID = "eeeeeeee-e0a1-c000-0013-000000000001";

// Per-photo evaluation conversations (Karen homeowner_dm)
export const KAREN_PHOTO_FENCE_CONV_ID = "eeeeeeee-e0a1-c000-0020-000000000001";
export const KAREN_PHOTO_WINDOW_CONV_ID = "eeeeeeee-e0a1-c000-0021-000000000001";
export const KAREN_PHOTO_TOILET_CONV_ID = "eeeeeeee-e0a1-c000-0022-000000000001";
export const KAREN_PHOTO_SHOWER_CONV_ID = "eeeeeeee-e0a1-c000-0023-000000000001";
export const KAREN_PHOTO_YARD_CONV_ID = "eeeeeeee-e0a1-c000-0024-000000000001";

// ── General Village inbound (unlinked / marketplace) ──────────────────────────
// A homeowner who is NOT anyone's customer texts Village's general line. Village
// must triage what it sees, ask a few questions, and search for local pros.
export const GREG_ACTOR_ID = "eeeeeeee-e0a1-0004-0006-000000000001";
export const GREG_GENERAL_FENCE_CONV_ID = "eeeeeeee-e0a1-c000-0030-000000000001";
export const GREG_GENERAL_DESCRIBE_CONV_ID = "eeeeeeee-e0a1-c000-0031-000000000001";
export const GREG_GENERAL_YARD_CONV_ID = "eeeeeeee-e0a1-c000-0032-000000000001";

// Dedicated provider receipt conversations. Isolated from MIKE_PROVIDER_CONV_ID
// so seeded receipt images don't leak into the text-only provider scenarios
// (which previously caused phantom "you sent 3 images" hallucinations).
export const MIKE_RECEIPT_BASIC_CONV_ID = "eeeeeeee-e0a1-c000-0040-000000000001";
export const MIKE_RECEIPT_NOCTX_CONV_ID = "eeeeeeee-e0a1-c000-0041-000000000001";
export const MIKE_RECEIPT_CUSTOMER_CONV_ID = "eeeeeeee-e0a1-c000-0042-000000000001";

// Deterministic eval bookings (see scripts/seed-eval.ts bookingDefs)
export const KAREN_ACCEPTED_BOOKING_ID = "eeeeeeee-e0a1-b000-0001-000000000001";
export const DAVID_ACCEPTED_BOOKING_ID = "eeeeeeee-e0a1-b000-0002-000000000001";
