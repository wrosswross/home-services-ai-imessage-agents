// The shape of one job as the calendar and the job list read it.

export type JobItem = {
  /** Booking id (or crew-dispatch id). ETA / travel APIs use this. */
  id: string;
  /** Same as `id` for bookings; null for standalone crew dispatches. */
  bookingId?: string | null;
  /** JobDay id when the row came from the day-window JobDay feed. */
  jobDayId?: string | null;
  status: string;
  etaStatus?: string | null;
  dispatchStatus?: string | null;
  conversationId: string | null;
  scheduledAt: string;
  estimatedDurationMin: number | null;
  description: string | null;
  customerName: string | null;
  customerProfileId: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string;
  state: string;
  zip: string;
  totalCents: number | null;
  quotedAmountCents: number | null;
  categoryName: string | null;
  isNextUp: boolean;
  customer: {
    firstName: string;
    lastName: string;
    phone: string;
  } | null;
  timeLock?: "flexible" | "fixed" | null;
  clockEnabled?: boolean;
  executionStatus?: "scheduled" | "active" | "paused" | "completed" | null;
  timer?: {
    activeMs: number;
    runningStartedAt: string | null;
    firstStartedAt: string | null;
    completedAt: string | null;
  } | null;
  sessions?: Array<{
    actorKind: "owner" | "crew";
    actorId: string;
    name: string;
    status: "running" | "paused" | "completed";
    activeMs: number;
    runningStartedAt: string | null;
  }> | null;
  openIssues?: Array<{
    id: string;
    reason: string;
    notes: string | null;
    createdAt: string;
  }>;
  assignees?: Array<{
    id: string;
    name: string;
    photoUrl: string | null;
    initials: string;
    role?: "owner" | "crew" | null;
  }>;
  assigneeRemainingCount?: number;
  latitude?: number | null;
  longitude?: number | null;
  formattedAddress?: string;
};
