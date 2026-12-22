// QuoteDocument: thin composition over shared PDF components.

import React from "react";
import { StyleSheet, Text, View } from "@react-pdf/renderer";

import { ActionFooter } from "./components/action-footer";
import { DocumentFooter } from "./components/document-footer";
import { DocumentHeader } from "./components/document-header";
import { DocumentShell } from "./components/document-shell";
import { LineItemTable } from "./components/line-item-table";
import { PartyBlock } from "./components/party-block";
import { SummaryBand } from "./components/summary-band";
import { TotalsStack } from "./components/totals-stack";
import type { QuoteViewModel } from "./quote-view-model";
import { colors, space, type, weights } from "./theme";

const styles = StyleSheet.create({
  expiredBanner: {
    backgroundColor: colors.dangerBg,
    borderRadius: 8,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    marginBottom: space.lg,
  },
  expiredText: {
    fontSize: type.label,
    color: colors.danger,
  },
  scopeBlock: {
    marginBottom: space.xxl,
  },
  scopeHeading: {
    fontSize: type.label,
    fontWeight: weights.medium,
    color: colors.text,
    marginBottom: 4,
  },
  scopeBody: {
    fontSize: type.label,
    color: colors.text,
  },
  notesBlock: {
    marginBottom: space.xxl,
  },
  notesHeading: {
    fontSize: type.label,
    fontWeight: weights.medium,
    color: colors.text,
    marginBottom: 4,
  },
  notesText: {
    fontSize: type.label,
    color: colors.text,
  },
  acceptanceBlock: {
    marginTop: space.sm,
    marginBottom: space.xl,
  },
  acceptanceRecord: {
    fontSize: type.label,
    color: colors.text,
  },
});

export type QuoteDocumentProps = {
  vm: QuoteViewModel;
  qrDataUri: string | null;
};

function runningHeaderLabel(vm: QuoteViewModel): string {
  const num = vm.header.documentNumber?.trim();
  return num
    ? `${vm.header.businessName} · ${vm.header.documentLabel} ${num}`
    : `${vm.header.businessName} · ${vm.header.documentLabel}`;
}

/** Compose a quote PDF from a display-ready view model. */
export function QuoteDocument({ vm, qrDataUri }: QuoteDocumentProps) {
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
      {vm.expiredBanner ? (
        <View style={styles.expiredBanner}>
          <Text style={styles.expiredText}>{vm.expiredBanner}</Text>
        </View>
      ) : null}
      <SummaryBand
        headlineLabel={vm.summary.headlineLabel}
        headlineValue={vm.summary.headlineValue}
        meta={vm.summary.meta}
        badge={vm.summary.badge}
      />
      <PartyBlock
        label={vm.preparedFor.label}
        name={vm.preparedFor.name}
        phone={vm.preparedFor.phone}
        email={vm.preparedFor.email}
        address={vm.preparedFor.address}
      />
      <LineItemTable items={vm.lineItems} />
      <TotalsStack rows={vm.totals.rows} />
      {vm.inclusions ? (
        <View style={styles.scopeBlock}>
          <Text style={styles.scopeHeading}>{"What's included"}</Text>
          <Text style={styles.scopeBody}>{vm.inclusions}</Text>
        </View>
      ) : null}
      {vm.exclusions ? (
        <View style={styles.scopeBlock}>
          <Text style={styles.scopeHeading}>Not included</Text>
          <Text style={styles.scopeBody}>{vm.exclusions}</Text>
        </View>
      ) : null}
      {vm.notes ? (
        <View style={styles.notesBlock}>
          <Text style={styles.notesHeading}>Notes</Text>
          <Text style={styles.notesText}>{vm.notes}</Text>
        </View>
      ) : null}
      {vm.action ? (
        <ActionFooter
          variant={vm.action.variant}
          ctaTone="brand"
          spacing="roomy"
          ctaLabel={vm.action.ctaLabel}
          url={vm.action.url}
          qrDataUri={qrDataUri}
          qrCaption={vm.action.qrCaption}
          detailLine={vm.action.detailLine}
          termsHeading={vm.action.termsHeading}
          termsLines={vm.action.termsLines}
        />
      ) : null}
      {vm.acceptance?.record ? (
        <View style={styles.acceptanceBlock}>
          <Text style={styles.acceptanceRecord}>{vm.acceptance.record}</Text>
        </View>
      ) : null}
    </DocumentShell>
  );
}
