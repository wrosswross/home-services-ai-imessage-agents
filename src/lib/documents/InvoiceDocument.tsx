// InvoiceDocument: thin composition over shared PDF components.

import React from "react";
import { Image, StyleSheet, Text, View } from "@react-pdf/renderer";

import { ActionFooter } from "./components/action-footer";
import { DocumentFooter } from "./components/document-footer";
import { DocumentHeader } from "./components/document-header";
import { DocumentShell } from "./components/document-shell";
import { LineItemTable } from "./components/line-item-table";
import { PartyBlock } from "./components/party-block";
import { SummaryBand } from "./components/summary-band";
import { TotalsStack } from "./components/totals-stack";
import type { InvoiceViewModel } from "./invoice-view-model";
import { colors, space, type, weights } from "./theme";

const styles = StyleSheet.create({
  quoteLinkage: {
    fontSize: type.label,
    color: colors.muted,
    marginBottom: space.lg,
  },
  notesBlock: {
    marginBottom: space.lg,
  },
  notesHeading: {
    fontSize: type.label,
    fontWeight: weights.medium,
    color: colors.text,
    marginBottom: space.xs,
  },
  notesText: {
    fontSize: type.label,
    color: colors.text,
  },
  photosGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.md,
    marginBottom: space.lg,
  },
  photoCell: {
    width: 120,
    overflow: "hidden",
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  photoImage: {
    width: 120,
    height: 90,
    objectFit: "cover",
  },
  photoCaption: {
    fontSize: type.footer,
    color: colors.muted,
    marginTop: space.xs,
  },
});

export type InvoiceDocumentProps = {
  vm: InvoiceViewModel;
  qrDataUri: string | null;
};

function runningHeaderLabel(vm: InvoiceViewModel): string {
  const num = vm.header.documentNumber?.trim();
  return num
    ? `${vm.header.businessName} · ${vm.header.documentLabel} ${num}`
    : `${vm.header.businessName} · ${vm.header.documentLabel}`;
}

/** Compose an invoice PDF from a display-ready view model. */
export function InvoiceDocument({ vm, qrDataUri }: InvoiceDocumentProps) {
  return (
    <DocumentShell
      runningHeader={runningHeaderLabel(vm)}
      footer={
        <DocumentFooter
          reference={vm.footerReference}
          providerUrl={vm.footerProviderUrl}
        />
      }
    >
      <DocumentHeader
        businessName={vm.header.businessName}
        phone={vm.header.phone}
        email={vm.header.email}
        cityState={vm.header.cityState}
        licenseNumber={vm.header.licenseNumber}
        logoUrl={vm.header.logoUrl}
        providerUrl={vm.header.providerUrl}
        documentLabel={vm.header.documentLabel}
        documentNumber={vm.header.documentNumber}
      />
      <SummaryBand
        headlineLabel={vm.summary.headlineLabel}
        headlineValue={vm.summary.headlineValue}
        headlineMuted={vm.summary.headlineMuted}
        meta={vm.summary.meta}
        badge={vm.summary.badge}
      />
      <PartyBlock
        label={vm.billTo.label}
        name={vm.billTo.name}
        phone={vm.billTo.phone}
        email={vm.billTo.email}
        address={vm.billTo.address}
      />
      {vm.quoteLinkage ? (
        <Text style={styles.quoteLinkage}>{vm.quoteLinkage}</Text>
      ) : null}
      <LineItemTable items={vm.lineItems} />
      <TotalsStack rows={vm.totals.rows} />
      {vm.notes ? (
        <View style={styles.notesBlock} wrap={false}>
          <Text style={styles.notesHeading}>Notes</Text>
          <Text style={styles.notesText}>{vm.notes}</Text>
        </View>
      ) : null}
      {vm.photos.length > 0 ? (
        <View style={styles.photosGrid}>
          {vm.photos.map((photo, i) => (
            <View key={`${photo.url}-${i}`} style={styles.photoCell} wrap={false}>
              {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image has no alt */}
              <Image src={photo.url} style={styles.photoImage} />
              {photo.caption ? (
                <Text style={styles.photoCaption}>{photo.caption}</Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
      {vm.action ? (
        <ActionFooter
          variant={vm.action.variant}
          ctaLabel={vm.action.ctaLabel}
          url={vm.action.url}
          qrDataUri={qrDataUri}
          qrCaption={vm.action.qrCaption}
          detailLine={vm.action.detailLine}
          termsHeading={vm.action.termsHeading}
          termsLines={vm.action.termsLines}
        />
      ) : null}
    </DocumentShell>
  );
}
