import React from "react";
import { StyleSheet, Text, View } from "@react-pdf/renderer";

import { colors, columns, fmt, space, type, weights } from "../theme";

const styles = StyleSheet.create({
  stack: {
    alignItems: "flex-end",
    marginBottom: space.xxl,
  },
  row: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    marginBottom: 4,
  },
  totalRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    marginTop: space.sm,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
  },
  label: {
    fontSize: type.label,
    color: colors.muted,
    textAlign: "right",
    marginRight: space.md,
  },
  value: {
    width: columns.amount,
    fontSize: type.lineItem,
    color: colors.text,
    textAlign: "right",
  },
  totalLabel: {
    fontSize: type.total,
    fontWeight: weights.medium,
    color: colors.text,
    textAlign: "right",
    marginRight: space.md,
  },
  totalValue: {
    width: columns.amount,
    fontSize: type.total,
    fontWeight: weights.medium,
    color: colors.navy,
    textAlign: "right",
  },
});

export type TotalsStackRow = {
  label: string;
  valueCents: number;
  kind?: "normal" | "total";
};

export type TotalsStackProps = {
  rows: TotalsStackRow[];
};

/** Right-aligned totals; value column width matches line-item amount (90pt). */
export function TotalsStack({ rows }: TotalsStackProps) {
  if (rows.length === 0) return null;

  // Keep the totals block intact across page breaks (no orphaned Subtotal/Total).
  return (
    <View style={styles.stack} wrap={false}>
      {rows.map((row, i) => {
        const isTotal = row.kind === "total";
        return (
          <View
            key={`${row.label}-${i}`}
            style={isTotal ? styles.totalRow : styles.row}
          >
            <Text style={isTotal ? styles.totalLabel : styles.label}>
              {row.label}
            </Text>
            <Text style={isTotal ? styles.totalValue : styles.value}>
              {fmt(row.valueCents)}
            </Text>
          </View>
        );
      })}
    </View>
  );
}
