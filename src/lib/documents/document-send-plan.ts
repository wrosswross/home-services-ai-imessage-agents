// Shared destination plan for invoice/quote send and the send-plan preview.
// Keep skip reasons here so the live send path and the sheet cannot drift.

import { Prisma } from "@prisma/client";

import {
  resolveCustomerCoordinationSmsTarget,
  type CustomerSmsChatTarget,
} from "@/lib/delivery/customer-provider-group";
import { formatPhoneDisplay } from "@/lib/inbox/format-display-name";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";

export const DOCUMENT_SEND_SKIP = {
  noPhone: "no phone on file",
  invalidPhone: "phone number on file is not valid",
  noSmsRoute: "no Village text number is set up",
  noEmail: "no email on file",
} as const;

export type DocumentSendPlanSms = {
  available: boolean;
  toE164: string | null;
  toDisplay: string | null;
  via: "group" | "direct" | null;
  fromE164: string | null;
  skipReason: string | null;
};

export type DocumentSendPlanEmail = {
  available: boolean;
  to: string | null;
  skipReason: string | null;
};

export type DocumentSendPlan = {
  sms: DocumentSendPlanSms;
  email: DocumentSendPlanEmail;
};

export type DocumentSendPlanInput = {
  customerPhone: string | null;
  customerEmail: string | null;
  smsTarget: Pick<CustomerSmsChatTarget, "isGroup" | "fromPhoneE164"> | null;
};

export function buildDocumentSendPlan(input: DocumentSendPlanInput): DocumentSendPlan {
  const rawPhone = input.customerPhone?.trim() || null;
  const normalizedPhone = rawPhone ? tryNormalizePhone(rawPhone) : null;

  let sms: DocumentSendPlanSms;
  if (!rawPhone) {
    sms = {
      available: false,
      toE164: null,
      toDisplay: null,
      via: null,
      fromE164: null,
      skipReason: DOCUMENT_SEND_SKIP.noPhone,
    };
  } else if (!normalizedPhone) {
    sms = {
      available: false,
      toE164: null,
      toDisplay: null,
      via: null,
      fromE164: null,
      skipReason: DOCUMENT_SEND_SKIP.invalidPhone,
    };
  } else if (!input.smsTarget) {
    sms = {
      available: false,
      toE164: normalizedPhone,
      toDisplay: formatPhoneDisplay(normalizedPhone),
      via: null,
      fromE164: null,
      skipReason: DOCUMENT_SEND_SKIP.noSmsRoute,
    };
  } else {
    sms = {
      available: true,
      toE164: normalizedPhone,
      toDisplay: formatPhoneDisplay(normalizedPhone),
      via: input.smsTarget.isGroup ? "group" : "direct",
      fromE164: input.smsTarget.fromPhoneE164,
      skipReason: null,
    };
  }

  const emailTo = input.customerEmail?.trim() || null;
  const email: DocumentSendPlanEmail = emailTo
    ? { available: true, to: emailTo, skipReason: null }
    : { available: false, to: null, skipReason: DOCUMENT_SEND_SKIP.noEmail };

  return { sms, email };
}

export async function resolveCustomerEmail(
  tenantId: string,
  customerName: string,
  storedEmail: string | null,
): Promise<string | null> {
  if (storedEmail?.trim()) return storedEmail.trim();
  const customers = await providerData.lookupCustomer(tenantId, {
    name: customerName,
  });
  return customers[0]?.email ?? null;
}

export async function loadInvoiceSendContacts(
  tenantId: string,
  invoiceId: string,
): Promise<{
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
} | null> {
  const rows = await prisma.$queryRaw<
    Array<{
      customer_name: string;
      customer_email: string | null;
      customer_phone: string | null;
    }>
  >(Prisma.sql`
    SELECT i.customer_name, i.customer_email, i.customer_phone
    FROM public.invoices i
    WHERE i.id = ${invoiceId}::uuid AND i.provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);
  const row = rows[0];
  if (!row) return null;
  return {
    customerName: row.customer_name,
    customerEmail: row.customer_email?.trim() || null,
    customerPhone: row.customer_phone?.trim() || null,
  };
}

export async function planInvoiceDocumentSend(
  tenantId: string,
  invoiceId: string,
): Promise<DocumentSendPlan> {
  const contacts = await loadInvoiceSendContacts(tenantId, invoiceId);
  if (!contacts) {
    throw new Error("Invoice not found or access denied");
  }

  const customerEmail = await resolveCustomerEmail(
    tenantId,
    contacts.customerName,
    contacts.customerEmail,
  );

  const normalizedPhone = contacts.customerPhone
    ? tryNormalizePhone(contacts.customerPhone)
    : null;

  const smsTarget = normalizedPhone
    ? await resolveCustomerCoordinationSmsTarget({
        tenantId,
        customerPhoneE164: normalizedPhone,
        dryRun: true,
      })
    : null;

  return buildDocumentSendPlan({
    customerPhone: contacts.customerPhone,
    customerEmail,
    smsTarget,
  });
}
