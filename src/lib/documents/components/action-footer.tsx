import React from "react";
import { Image, Link, StyleSheet, Text, View } from "@react-pdf/renderer";

import { colors, qrSize, space, type, weights } from "../theme";

const styles = StyleSheet.create({
  section: {
    marginTop: space.sm,
    marginBottom: space.lg,
  },
  roomySection: {
    marginTop: space.xl,
    marginBottom: space.lg,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  left: {
    flex: 1,
    paddingRight: space.xl,
  },
  cta: {
    backgroundColor: colors.navy,
    borderRadius: 8,
    paddingVertical: space.md,
    paddingHorizontal: space.xl,
    alignSelf: "flex-start",
  },
  brandCta: {
    backgroundColor: colors.brandGreen,
  },
  ctaText: {
    color: colors.white,
    fontSize: type.lineItem,
    fontWeight: weights.medium,
  },
  urlText: {
    fontSize: type.footer,
    color: colors.muted,
    marginTop: space.sm,
  },
  detailLine: {
    fontSize: type.label,
    color: colors.muted,
    marginTop: space.sm,
  },
  archiveDetail: {
    fontSize: type.lineItem,
    fontWeight: weights.medium,
    color: colors.text,
    marginBottom: space.sm,
  },
  qrBlock: {
    width: qrSize,
    alignItems: "center",
  },
  qrImage: {
    width: qrSize,
    height: qrSize,
  },
  qrCaption: {
    fontSize: type.footer,
    color: colors.muted,
    marginTop: space.xs,
    textAlign: "center",
  },
  termsBlock: {
    marginTop: space.md,
  },
  termsHeading: {
    fontSize: type.label,
    fontWeight: weights.medium,
    color: colors.text,
    marginBottom: space.xs,
  },
  termsLine: {
    fontSize: type.footer,
    color: colors.muted,
    marginTop: 2,
  },
});

export type ActionFooterProps = {
  /** Archive/receipts omit the faux button and keep a small URL/QR. */
  variant?: "cta" | "archive";
  ctaTone?: "default" | "brand";
  spacing?: "default" | "roomy";
  ctaLabel?: string;
  url: string;
  /** When null (QR generation failed), the QR column collapses entirely. */
  qrDataUri: string | null;
  qrCaption: string;
  detailLine?: string;
  termsLines?: string[];
  termsHeading?: string;
};

/**
 * CTA button (full Link hit target), plain URL, optional QR, optional detail + terms.
 * Terms block collapses entirely when termsLines is empty/absent.
 * QR column collapses when qrDataUri is null.
 */
export function ActionFooter({
  variant = "cta",
  ctaTone = "default",
  spacing = "default",
  ctaLabel,
  url,
  qrDataUri,
  qrCaption,
  detailLine,
  termsLines,
  termsHeading,
}: ActionFooterProps) {
  const hasTerms = Boolean(termsLines && termsLines.length > 0);
  const showCta = variant === "cta" && Boolean(ctaLabel);

  return (
    <View style={spacing === "roomy" ? styles.roomySection : styles.section}>
      {/* CTA + QR stay together; terms may wrap to the next page if needed. */}
      <View style={styles.row} wrap={false}>
        <View style={styles.left}>
          {showCta ? (
            <Link src={url} style={{ textDecoration: "none" }}>
              <View style={ctaTone === "brand" ? [styles.cta, styles.brandCta] : styles.cta}>
                <Text style={styles.ctaText}>{ctaLabel}</Text>
              </View>
            </Link>
          ) : null}
          {showCta ? <Text style={styles.urlText}>{url}</Text> : null}
          {detailLine ? (
            <Text style={showCta ? styles.detailLine : styles.archiveDetail}>
              {detailLine}
            </Text>
          ) : null}
          {!showCta ? (
            <Link src={url} style={{ textDecoration: "none" }}>
              <Text style={styles.urlText}>{url}</Text>
            </Link>
          ) : null}
        </View>
        {qrDataUri ? (
          <View style={styles.qrBlock}>
            {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image has no alt */}
            <Image src={qrDataUri} style={styles.qrImage} />
            <Text style={styles.qrCaption}>{qrCaption}</Text>
          </View>
        ) : null}
      </View>
      {hasTerms ? (
        <View style={styles.termsBlock} wrap={false}>
          {termsHeading ? (
            <Text style={styles.termsHeading}>{termsHeading}</Text>
          ) : null}
          {termsLines!.map((line, i) => (
            <Text key={i} style={styles.termsLine}>
              {line}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}
