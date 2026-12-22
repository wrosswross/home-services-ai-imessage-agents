import { z } from "zod";
import { AUTOPAY_PENDING_SEND_MESSAGE, isAutopayChargePending } from "@/records/lib/autopay/charge-pending";
import { prisma } from "@/records/lib/prisma";
import {
  DOCUMENT_SMS_MAX_LENGTH,
  resolveDocumentSmsBody,
  type DocumentSendChannel,
} from "@/records/lib/builders/document-sms";
import { formatMoney } from "@/records/lib/format/money";
import { invoiceServiceLabel } from "@/records/lib/invoices/email-opening";
import { resolveCardDashboardHref } from "@/records/lib/inbox/card-dashboard-link";
import {
  invoiceReminderBlocker,
  invoiceReminderText,
  loadReminderPayment,
  sendInvoiceForUser,
  sendInvoiceReminderForUser,
} from "@/records/lib/invoices/send";
import { providerDisplayName } from "@/records/lib/provider/display-name";
import { isCompleteQuoteAddress } from "@/records/lib/quotes/quote-address";
import { sendQuoteForUser } from "@/records/lib/quotes/send";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import {
  isDryRunProfile,
  issueSendConfirmation,
  previewDigest,
  verifySendConfirmation,
  type SendKind,
} from "@/records/lib/mcp/send-confirmation";
import {
  absoluteUrl,
  requireWriteScope,
  routeError,
  PLANS_PATH,
  withIdempotency,
} from "@/records/lib/mcp/write-support";

type ToolError = ReturnType<typeof mcpError>;

const QUOTE_SENDABLE = new Set(["draft", "sent", "viewed"]);
const INVOICE_SENDABLE = new Set(["draft", "sent", "viewed", "overdue"]);

/** Everything the provider approves: what goes out, to whom, and how. */
type SendPreview = {
  kind: SendKind;
  id: string;
  customerName: string;
  phone: string | null;
  email: string | null;
  channels: DocumentSendChannel[];
  /** Exact text message, when one is sent. */
  text: string | null;
  link: string;
  totalCents: number;
  documentLabel: string;
  isResend: boolean;
};

function dashboardUrl(kind: "quote" | "invoice", id: string): string | null {
  const href = resolveCardDashboardHref(kind, id);
  return href ? absoluteUrl(href) : null;
}

function documentChannels(phone: string | null, email: string | null): DocumentSendChannel[] {
  const channels: DocumentSendChannel[] = [];
  if (phone) channels.push("sms");
  if (email) channels.push("email");
  return channels;
}

async function providerIdentity(ctx: McpContext) {
  const provider = await prisma.providerProfile.findUnique({
    where: { id: ctx.providerProfileId },
    select: {
      businessName: true,
      user: { select: { firstName: true, lastName: true } },
    },
  });
  return {
    firstName: provider?.user.firstName ?? "",
    businessName: providerDisplayName({
      businessName: provider?.businessName,
      firstName: provider?.user.firstName,
      lastName: provider?.user.lastName,
    }),
  };
}

async function buildPreview(
  ctx: McpContext,
  kind: SendKind,
  id: string,
  message: string | undefined,
): Promise<SendPreview | ToolError> {
  if (kind === "quote") {
    const quote = await prisma.quote.findFirst({
      where: { id, providerProfileId: ctx.providerProfileId },
      include: {
        lineItems: {
          select: { name: true, type: true, parentLineItemId: true },
          orderBy: { sortOrder: "asc" },
        },
      },
    });
    if (!quote) return mcpError("Quote not found.");
    if (!QUOTE_SENDABLE.has(quote.status)) {
      return mcpError(`This quote is ${quote.status}, so it can't be sent again.`);
    }
    if (quote.status === "draft" && !isCompleteQuoteAddress(quote)) {
      return mcpError(
        "This quote needs a job address Village can find on the map before it can be sent. Add or correct it with update_draft, or open the quote in Village and choose the address from the suggestions, then try again.",
        { dashboardUrl: dashboardUrl("quote", quote.id) },
      );
    }
    const channels = documentChannels(quote.customerPhone, quote.customerEmail);
    if (channels.length === 0) {
      return mcpError(
        "This quote has no customer phone or email. Add one with update_draft first.",
      );
    }
    const link = absoluteUrl(`/quotes/${quote.token}`);
    const identity = await providerIdentity(ctx);
    const text = channels.includes("sms")
      ? resolveDocumentSmsBody({
          kind: "quote",
          customerName: quote.customerName,
          businessName: identity.businessName,
          service: invoiceServiceLabel({ lineItems: quote.lineItems }),
          totalCents: quote.totalCents,
          publicUrl: link,
          editedBody: message,
        })
      : null;
    return {
      kind,
      id: quote.id,
      customerName: quote.customerName,
      phone: quote.customerPhone,
      email: quote.customerEmail,
      channels,
      text,
      link,
      totalCents: quote.totalCents,
      documentLabel: "quote",
      isResend: quote.status !== "draft",
    };
  }

  const invoice = await prisma.invoice.findFirst({
    where: { id, providerProfileId: ctx.providerProfileId },
  });
  if (!invoice) return mcpError("Invoice not found.");
  // The saved card is being charged for this visit: no invoice, no reminder.
  // Said at preview, so the owner is never shown a text that can't go out.
  if (isAutopayChargePending(invoice)) return mcpError(AUTOPAY_PENDING_SEND_MESSAGE);
  const link = absoluteUrl(`/invoices/${invoice.token}`);
  const identity = await providerIdentity(ctx);

  // A reminder never needs a prior send. A draft invoice is
  // sent, and that is the reminder.
  if (kind === "payment_reminder" && invoice.status === "draft") {
    return buildPreview(ctx, "invoice", id, message);
  }

  if (kind === "payment_reminder") {
    const blocker = invoiceReminderBlocker(invoice);
    if (blocker) {
      return mcpError(
        invoice.customerPhone
          ? `${blocker}.`.replace(/\.\.$/, ".")
          : "No phone on file for this customer, so a reminder text can't go out. Add their number with update_customer, or send the invoice again (prepare_send kind invoice) to reach them by email.",
      );
    }
    return {
      kind,
      id: invoice.id,
      customerName: invoice.customerName,
      phone: invoice.customerPhone,
      email: null,
      channels: ["sms"],
      text: invoiceReminderText({
        firstName: identity.firstName,
        invoiceNumber: invoice.invoiceNumber,
        totalCents: invoice.totalCents,
        token: invoice.token,
        payment: await loadReminderPayment(ctx.providerProfileId),
      }),
      link,
      totalCents: invoice.totalCents,
      documentLabel: `invoice ${invoice.invoiceNumber}`,
      isResend: true,
    };
  }

  if (!INVOICE_SENDABLE.has(invoice.status)) {
    return mcpError(`This invoice is ${invoice.status}, so it can't be sent again.`);
  }
  const channels = documentChannels(invoice.customerPhone, invoice.customerEmail);
  if (channels.length === 0) {
    return mcpError(
      "This invoice has no customer phone or email. Add one with update_draft first.",
    );
  }
  const text = channels.includes("sms")
    ? resolveDocumentSmsBody({
        kind: "invoice",
        customerName: invoice.customerName,
        businessName: identity.businessName,
        invoiceNumber: invoice.invoiceNumber,
        publicUrl: link,
        editedBody: message,
      })
    : null;
  return {
    kind,
    id: invoice.id,
    customerName: invoice.customerName,
    phone: invoice.customerPhone,
    email: invoice.customerEmail,
    channels,
    text,
    link,
    totalCents: invoice.totalCents,
    documentLabel: `invoice ${invoice.invoiceNumber}`,
    isResend: invoice.status !== "draft",
  };
}

/** Links handed to the owner carry ?preview=1; the page's Share button gives the clean one. */
function ownerPreviewLink(link: string): string {
  return link.includes("?") ? `${link}&preview=1` : `${link}?preview=1`;
}

function isToolError(value: SendPreview | ToolError): value is ToolError {
  return "isError" in value && value.isError === true;
}

function digestOf(preview: SendPreview): string {
  return previewDigest({
    kind: preview.kind,
    id: preview.id,
    phone: preview.phone,
    email: preview.email,
    channels: preview.channels.join(","),
    text: preview.text,
    totalCents: preview.totalCents,
  });
}

function channelWords(channels: DocumentSendChannel[]): string {
  const words = channels.map((c) => (c === "sms" ? "text" : "email"));
  return words.join(" and ");
}

/* ---------------------------------------------------------------- prepare_send */

export const prepareSendInputSchema = {
  kind: z
    .enum(["quote", "invoice", "payment_reminder"])
    .describe(
      "quote or invoice sends the document to the customer; payment_reminder texts the payment link for an unpaid invoice.",
    ),
  id: z
    .string()
    .uuid()
    .describe("The quote id (kind quote) or invoice id (invoice, payment_reminder)."),
  message: z
    .string()
    .max(DOCUMENT_SMS_MAX_LENGTH)
    .optional()
    .describe(
      "Optional wording for the text message (quote or invoice only). The document link is added automatically. Omit to use the provider's standard message.",
    ),
};

export async function prepareSend(
  ctx: McpContext,
  args: { kind: SendKind; id: string; message?: string },
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;
  if (args.kind === "payment_reminder" && args.message) {
    return mcpError("Payment reminders use Village's standard wording; omit message.");
  }

  const preview = await buildPreview(ctx, args.kind, args.id, args.message);
  if (isToolError(preview)) return preview;
  if (preview.text && preview.text.length > DOCUMENT_SMS_MAX_LENGTH) {
    return mcpError(
      `That text is too long once the link is added (${preview.text.length} of ${DOCUMENT_SMS_MAX_LENGTH} characters). Shorten the message.`,
    );
  }

  const confirmation = issueSendConfirmation({
    providerProfileId: ctx.providerProfileId,
    kind: preview.kind,
    id: preview.id,
    digest: digestOf(preview),
    message: args.message,
  });
  const demo = isDryRunProfile(ctx.providerProfileId);
  const verb = preview.kind === "payment_reminder" ? "a payment reminder for" : "";
  // Asked for a reminder on a draft, so the invoice itself goes.
  const draftAsReminder = args.kind === "payment_reminder" && preview.kind === "invoice";
  const what = `${verb} ${preview.documentLabel}`.trim();

  return mcpSuccess({
    summary: `Nothing has been sent yet. Show the provider this preview of ${what} for ${preview.customerName} (${formatMoney(preview.totalCents)}) by ${channelWords(preview.channels)}, and call confirm_send with the confirmationToken only after they say yes.${demo ? " This is a demo account: confirming runs every check but delivers nothing." : ""}`,
    preview: {
      kind: preview.kind,
      to: {
        name: preview.customerName,
        ...(preview.channels.includes("sms") ? { phone: preview.phone } : {}),
        ...(preview.channels.includes("email") ? { email: preview.email } : {}),
      },
      channels: preview.channels.map((c) => (c === "sms" ? "text" : "email")),
      ...(preview.text ? { textMessage: preview.text } : {}),
      ...(preview.channels.includes("email")
        ? { email: `Village emails the ${preview.kind} with a link to view it.` }
        : {}),
      // The owner looking at it never counts as the customer opening it.
      link: ownerPreviewLink(preview.link),
      totalCents: preview.totalCents,
      ...(draftAsReminder
        ? { note: "This invoice was still a draft, so sending it is the reminder." }
        : preview.isResend && preview.kind !== "payment_reminder"
          ? { note: `This ${preview.kind} was already sent; confirming sends it again.` }
          : {}),
    },
    confirmationToken: confirmation.token,
    expiresAt: confirmation.expiresAt,
    ...(demo ? { demoAccount: true } : {}),
  });
}

/* ---------------------------------------------------------------- confirm_send */

export const confirmSendInputSchema = {
  confirmationToken: z
    .string()
    .min(20)
    .max(4000)
    .describe("The confirmationToken from prepare_send, after the provider approved the preview."),
};

export async function confirmSend(ctx: McpContext, args: { confirmationToken: string }) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;

  const verified = verifySendConfirmation(args.confirmationToken, ctx.providerProfileId);
  if (!verified.ok) {
    if (verified.reason === "expired") {
      return mcpError("That preview expired (they last 10 minutes). Call prepare_send again.");
    }
    return mcpError("That confirmation token isn't valid. Call prepare_send again.");
  }
  const { claims } = verified;

  // Replays return the first result, so a retried confirm never sends twice.
  return withIdempotency(ctx, "confirm_send", claims.n, async () => {
    const approved = await buildPreview(ctx, claims.k, claims.id, claims.m);
    if (isToolError(approved)) return approved;
    if (digestOf(approved) !== claims.h) {
      return mcpError(
        "This changed since the preview (customer, contact details, amount or message). Call prepare_send again and show the provider the new preview.",
      );
    }

    ctx.audit = {
      entityType: claims.k === "quote" ? "quote" : "invoice",
      entityId: claims.id,
    };
    const what =
      claims.k === "payment_reminder"
        ? `a payment reminder for ${approved.documentLabel}`
        : approved.documentLabel;

    if (isDryRunProfile(ctx.providerProfileId)) {
      return mcpSuccess({
        summary: `Demo account: ${what} for ${approved.customerName} passed every check, but nothing was delivered.`,
        sent: false,
        demoAccount: true,
      });
    }

    const forwarded = {
      conversationId: null,
      channels: approved.channels,
      ...(approved.text && claims.k !== "payment_reminder" ? { smsBody: approved.text } : {}),
    };
    const result =
      claims.k === "quote"
        ? await sendQuoteForUser(ctx.userId, claims.id, forwarded)
        : claims.k === "invoice"
          ? await sendInvoiceForUser(ctx.userId, claims.id, forwarded)
          : await sendInvoiceReminderForUser(ctx.userId, claims.id, {
              idempotencyKey: `mcp-reminder:${claims.n}`,
            });

    if (result.status === 403 && result.body.upgrade) {
      return mcpError(
        typeof result.body.error === "string"
          ? result.body.error
          : "This plan's monthly limit is used.",
        { plansUrl: absoluteUrl(PLANS_PATH) },
      );
    }
    const failed = routeError(result);
    if (failed) return failed;

    return mcpSuccess({
      summary: `Sent ${what} to ${approved.customerName} by ${channelWords(approved.channels)}.`,
      sent: true,
      kind: claims.k,
      id: claims.id,
      link: ownerPreviewLink(approved.link),
      ...(claims.k !== "payment_reminder"
        ? { dashboardUrl: dashboardUrl(claims.k, claims.id) }
        : {}),
    });
  });
}
