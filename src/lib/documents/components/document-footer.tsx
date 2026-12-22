import React from "react";
import { Link, StyleSheet, Text, View } from "@react-pdf/renderer";

import { colors, page, space, type } from "../theme";

const styles = StyleSheet.create({
  footer: {
    position: "absolute",
    bottom: page.footerOffset,
    left: page.marginLeft,
    right: page.marginRight,
  },
  rule: {
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
    marginBottom: space.sm,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  text: {
    fontSize: type.footer,
    color: colors.muted,
  },
  referenceLink: {
    fontSize: type.footer,
    color: colors.muted,
    textDecoration: "underline",
  },
  poweredRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  poweredLink: {
    fontSize: type.footer,
    color: colors.skyBlue,
    textDecoration: "underline",
  },
});

export type DocumentFooterProps = {
  reference: string;
  providerUrl?: string;
  poweredBy?: string;
  villageUrl?: string;
};

/** Fixed page footer: hairline, reference left, powered-by or page numbers right. */
export function DocumentFooter({
  reference,
  providerUrl,
  poweredBy = "Powered by Village",
  villageUrl = "https://village.example.com",
}: DocumentFooterProps) {
  return (
    <View style={styles.footer} fixed>
      <View style={styles.rule} />
      <View style={styles.row}>
        {providerUrl ? (
          <Link src={providerUrl} style={styles.referenceLink}>
            {reference}
          </Link>
        ) : (
          <Text style={styles.text}>{reference}</Text>
        )}
        <View style={styles.poweredRow}>
          <Link src={villageUrl} style={styles.poweredLink}>
            {poweredBy}
          </Link>
          <Text
            style={styles.text}
            render={({ pageNumber, totalPages }) =>
              totalPages > 1 ? ` · Page ${pageNumber} of ${totalPages}` : ""
            }
          />
        </View>
      </View>
    </View>
  );
}
