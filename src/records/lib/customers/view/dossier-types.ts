import type { ClientNoteItem, ClientThread } from "@/records/lib/analytics/types";
import type { CustomerRecord } from "./types";

/** CRM customer contact block, or profile-derived contact when not yet in CRM. */
export interface DossierCustomer extends Omit<CustomerRecord, "id"> {
  /**
   * CRM `Customer.id` when the dossier is CRM-backed.
   * `null` for a read-only profile-backed dossier (`addToCrm: true`).
   */
  id: string | null;
}

export interface DossierFinancials {
  incomeCents: number;
  tipCents: number;
  expensesCents: number;
  netCents: number;
  unpaidInvoicesCount: number;
  /** Lifetime completed jobs for this linked profile. */
  totalJobs: number;
}

export interface DossierBooking {
  id: string;
  status: string;
  scheduledAt: string;
  amountCents: number | null;
  serviceName: string;
  conversationId: string | null;
}

export interface DossierQuote {
  id: string;
  status: string;
  totalCents: number;
  token: string;
  createdAt: string;
}

export interface DossierInvoice {
  id: string;
  invoiceNumber: string;
  status: string;
  totalCents: number;
  token: string;
  dueAt: string | null;
  paidAt: string | null;
  createdAt: string;
}

/**
 * Unified Customer Dossier payload from `GET /api/customers/[id]/dossier`.
 *
 * Path `[id]` is primarily a CRM `Customer.id`. Soft-links a
 * `CustomerProfile` via phone/email when possible. Supports
 * `?customerProfileId=` for By Client / profile-first opens.
 */
export interface CustomerDossier {
  customer: DossierCustomer;
  /** True when backed by a CRM row the provider can edit. */
  editable: boolean;
  /**
   * Present and `true` when the dossier is profile-backed with no CRM row ,
   * UI should offer "Add to CRM".
   */
  addToCrm: boolean;
  /** Income / expenses / net / unpaid; only when a CustomerProfile is linked. */
  financials: DossierFinancials | null;
  openBookings: DossierBooking[];
  recentBookings: DossierBooking[];
  quotes: DossierQuote[];
  invoices: DossierInvoice[];
  threads: ClientThread[];
  clientNotes: ClientNoteItem[];
  linkedCustomerProfileId: string | null;
  linkedCustomerUserId: string | null;
  /**
   * Legacy `Booking.conversationId` (`public.messaging_conversations`).
   * Flag-off dossier messaging still uses this. Do not treat it as a comms
   * thread id.
   */
  conversationId: string | null;
  /**
   * Real the messaging side conversation id for Activity and the Messages hatch.
   * Null when no thread exists. Never a legacy booking conversation id.
   */
  commsConversationId: string | null;
  /** Comms customer actor for `/api/inbox/activity`. Null when unresolved. */
  customerActorId: string | null;
}

/** Needs You unresolved-address fix loop; banner + Places confirm save. */
export type DossierAddressReview = {
  bookingId: string | null;
  taskId: string | null;
  addressFreeText: string | null;
};
