// Shape of a saved CRM customer as returned by GET /api/customers. Kept in one
// place so the list, detail, and edit surfaces share a single contract.
export interface CustomerRecord {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  latitude?: number | null;
  longitude?: number | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  referredByCustomerId: string | null;
  referredByLabel: string | null;
}

/** One read-time reconciled row from `GET /api/customers/directory`. */
export interface CustomerTableRow {
  id: string;
  customerId: string | null;
  customerProfileId: string | null;
  identityKind: "crm" | "profile" | "activity";
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  status: "recurring" | "recommendation" | "overdue" | "one_time";
  jobsCount: number;
  doneJobsCount: number;
  upcomingJobsCount: number;
  lastJobAt: string | null;
  /** When the customer was added; Recency sorts a customer with no jobs by it. */
  addedAt?: string | null;
  totalCents: number;
  tipCents: number;
  unpaidInvoicesCount: number;
  conversationId: string | null;
}

export interface CustomerDirectoryResponse {
  customers: CustomerTableRow[];
  source: {
    totalCount: number;
    recurringCount: number;
    recommendationCount: number;
    otherCount: number;
  };
}

export type CustomerSort = "recency" | "jobs" | "total" | "tips" | "name" | "location";
export type CustomerSortDir = "asc" | "desc";

// Related records for a customer, from GET /api/customers/[id]/related.
export interface CustomerRelatedQuote {
  id: string;
  status: string;
  totalCents: number;
  token: string;
  createdAt: string;
}

export interface CustomerRelatedInvoice {
  id: string;
  invoiceNumber: string;
  status: string;
  totalCents: number;
  token: string;
  dueAt: string | null;
  paidAt: string | null;
  createdAt: string;
}

export interface CustomerRelatedBooking {
  id: string;
  status: string;
  scheduledAt: string;
  amountCents: number | null;
  serviceName: string;
}

export interface CustomerRelated {
  quotes: CustomerRelatedQuote[];
  invoices: CustomerRelatedInvoice[];
  bookings: CustomerRelatedBooking[];
}

// Re-export dossier types so consumers can import from one module.
export type {
  CustomerDossier,
  DossierBooking,
  DossierCustomer,
  DossierFinancials,
  DossierInvoice,
  DossierQuote,
} from "./dossier-types";
