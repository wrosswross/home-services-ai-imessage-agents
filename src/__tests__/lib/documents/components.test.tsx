import React from "react";
import { describe, expect, it } from "vitest";
import { renderToBuffer } from "@react-pdf/renderer";

import { ActionFooter } from "@/lib/documents/components/action-footer";
import { DocumentFooter } from "@/lib/documents/components/document-footer";
import { DocumentHeader } from "@/lib/documents/components/document-header";
import { DocumentShell } from "@/lib/documents/components/document-shell";
import { LineItemTable } from "@/lib/documents/components/line-item-table";
import { PartyBlock } from "@/lib/documents/components/party-block";
import { SummaryBand } from "@/lib/documents/components/summary-band";
import { TotalsStack } from "@/lib/documents/components/totals-stack";
import { generateQrDataUri } from "@/lib/documents/qr";

describe("document PDF shared components", () => {
  it("LineItemTable returns null when items is empty", () => {
    expect(LineItemTable({ items: [] })).toBeNull();
  });

  it("renders a minimal DocumentShell with each shared component", async () => {
    const qrDataUri = await generateQrDataUri(
      "https://village.example.com/invoices/test",
    );

    const doc = (
      <DocumentShell
        footer={<DocumentFooter reference="INV-0004 · Avery's Home Services" />}
      >
        <DocumentHeader
          businessName="Avery's Home Services"
          phone="+14045551212"
          email="avery@example.com"
          logoUrl="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
          providerUrl="https://village.example.com/s/averys-home-services"
          documentLabel="Invoice"
          documentNumber="INV-0004"
        />
        <SummaryBand
          headlineLabel="Amount due"
          headlineValue="$115.00"
          meta={[
            { label: "Issued", value: "Jul 23, 2026" },
            { label: "Due", value: "" },
          ]}
          badge={{ text: "Unpaid", tone: "warning" }}
        />
        <PartyBlock label="Bill to" name="Karen Williams" />
        <LineItemTable
          items={[
            {
              name: "Lawn mowing",
              quantity: 1,
              unitPriceCents: 11500,
              lineTotalCents: 11500,
            },
          ]}
        />
        <LineItemTable items={[]} />
        <TotalsStack
          rows={[
            { label: "Subtotal", valueCents: 11500 },
            { label: "Tax", valueCents: 0 },
            { label: "Total", valueCents: 11500, kind: "total" },
          ]}
        />
        <ActionFooter
          ctaLabel="Pay this invoice - $115.00"
          url="https://village.example.com/invoices/test"
          qrDataUri={qrDataUri}
          qrCaption="Scan to pay"
          detailLine="Card, bank transfer, or Apple Pay. No account needed."
        />
      </DocumentShell>
    );

    const buffer = await renderToBuffer(doc);
    expect(buffer).toBeInstanceOf(Buffer);
    expect(buffer.byteLength).toBeGreaterThan(0);
    const pdfSource = buffer.toString("latin1");
    expect(pdfSource).toContain(
      "https://village.example.com/s/averys-home-services",
    );
    expect(pdfSource).toContain("https://village.example.com");
  }, 30_000);

  it("renders an archive receipt footer without a CTA button", async () => {
    const qrDataUri = await generateQrDataUri(
      "https://village.example.com/invoices/test",
    );
    const doc = (
      <DocumentShell
        footer={<DocumentFooter reference="INV-0004 · Shine Co" />}
      >
        <ActionFooter
          variant="archive"
          url="https://village.example.com/invoices/test"
          qrDataUri={qrDataUri}
          qrCaption="View online"
          detailLine="Paid in full. Nothing is due. Thank you for your business."
        />
      </DocumentShell>
    );

    const buffer = await renderToBuffer(doc);
    expect(buffer).toBeInstanceOf(Buffer);
    expect(buffer.byteLength).toBeGreaterThan(0);
  }, 30_000);
});
