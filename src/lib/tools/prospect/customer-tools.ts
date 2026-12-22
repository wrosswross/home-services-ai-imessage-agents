// Prospect customer import tool: contacts file, spreadsheet, photo, or text.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { commsAppBase } from "@/lib/documents/document-delivery";
import { prisma } from "@/lib/prisma";
import { importProspectCustomers, type CustomerImportSummary } from "@/lib/prospect/customer-import";
import { sendProspectImage } from "@/lib/prospect/send-image";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

function describeImport(s: CustomerImportSummary, mapSent: boolean): string {
  const lines = [
    `Added ${s.added} customers (${s.total} total)${s.duplicates > 0 ? `, skipped ${s.duplicates} duplicates` : ""}.`,
  ];
  if (s.addressesChecked > 0) lines.push(`Checked and corrected ${s.addressesChecked} addresses with Google.`);
  if (s.topAreas.length > 0) {
    lines.push(`Where their customers are: ${s.topAreas.map((a) => `${a.area} (${a.count})`).join(", ")}.`);
  }
  if (s.withoutAddress > 0) lines.push(`${s.withoutAddress} have no address yet.`);
  if (s.addressesNotFound.length > 0) {
    lines.push(`Couldn't find these addresses: ${s.addressesNotFound.slice(0, 5).join(", ")}.`);
  }
  if (s.needsReview.length > 0) {
    lines.push(
      `Ask them to check these (reason in brackets, ask only about that): ${s.needsReview.slice(0, 5).join(", ")}${s.needsReview.length > 5 ? ` and ${s.needsReview.length - 5} more` : ""}.`,
    );
  }
  if (s.notBookedRecently > 0) {
    lines.push(
      `${s.notBookedRecently} haven't had a job in 6+ months. Offer to write a re-book text they can send.`,
    );
  }
  if (s.unreadable.length > 0) lines.push(`${s.unreadable.length} file(s) couldn't be read; ask them to resend or try a screenshot.`);
  lines.push(`Their clean list to download and keep (include this link in your reply): ${commsAppBase()}/api/prospect/customers/${s.customersToken}`);
  lines.push(mapSent ? "Customer map image already sent above your reply." : "No map was sent; do not mention one.");
  lines.push("Their customers come with them when they sign up. Never contact these customers.");
  return lines.join("\n");
}

export function buildCustomerTools(draftId: string) {
  const importCustomers = createTool({
    name: "import_customers",
    description:
      "Bring over the provider's customer list from what they sent: a shared contacts file (.vcf), " +
      "a spreadsheet, a photo or screenshot of a list, or text they pasted. Pass the attachment URLs " +
      "from their message and/or the pasted text. Cleans phones, drops duplicates, checks addresses, " +
      "sends a map of their customers, and returns a summary plus a download link for the clean list.",
    parameters: z.object({
      attachmentUrls: z.array(z.string()).optional(),
      pastedText: z.string().optional(),
    }),
    handler: async (input) => {
      const urls = input.attachmentUrls ?? [];
      if (urls.length === 0 && !input.pastedText?.trim()) {
        return "Ask them to send the list: contacts, a photo, a screenshot, or a spreadsheet.";
      }
      const draft = await prisma.providerSignupDraft.findUnique({ where: { id: draftId } });
      if (!draft) return formatToolFailed("signup draft not found");
      const summary = await importProspectCustomers({
        ctx: requireCtx(),
        draft,
        attachmentUrls: urls,
        pastedText: input.pastedText,
      });
      if (summary.added === 0 && summary.total === 0) {
        return "Nothing readable came through. Ask them to resend, or try a screenshot or a contacts share.";
      }
      const mappable = await prisma.prospectCustomer.count({
        where: { draftId, lat: { not: null } },
      });
      const mapSent =
        summary.added > 0 &&
        mappable > 0 &&
        (await sendProspectImage({
          draft,
          imageUrl: `${commsAppBase()}/api/prospect/map/customers/${summary.customersToken}`,
          label: "Customer map",
          idempotencyKey: `prospect-customer-map:${draftId}:${summary.total}`,
        }));
      return formatToolOk(describeImport(summary, mapSent));
    },
  });

  return [importCustomers];
}
