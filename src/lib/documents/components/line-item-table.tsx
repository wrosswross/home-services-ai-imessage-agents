import React from "react";
import { StyleSheet, Text, View } from "@react-pdf/renderer";

import { colors, columns, fmt, space, type, weights } from "../theme";

const styles = StyleSheet.create({
  table: {
    marginBottom: space.lg,
  },
  headerRow: {
    flexDirection: "row",
    paddingBottom: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
    marginBottom: 0,
  },
  headerText: {
    fontSize: type.label,
    fontWeight: weights.medium,
    color: colors.muted,
  },
  row: {
    flexDirection: "row",
    paddingVertical: space.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  descriptionCol: {
    flex: 1,
    paddingRight: space.sm,
  },
  name: {
    fontSize: type.lineItem,
    color: colors.text,
  },
  detail: {
    fontSize: type.label,
    color: colors.muted,
    marginTop: 2,
  },
  qtyCol: {
    width: columns.qty,
    textAlign: "right",
    fontSize: type.lineItem,
    color: colors.text,
  },
  rateCol: {
    width: columns.rate,
    textAlign: "right",
    fontSize: type.lineItem,
    color: colors.text,
  },
  amountCol: {
    width: columns.amount,
    textAlign: "right",
    fontSize: type.lineItem,
    color: colors.text,
  },
  headerQty: {
    width: columns.qty,
    textAlign: "right",
  },
  headerRate: {
    width: columns.rate,
    textAlign: "right",
  },
  headerAmount: {
    width: columns.amount,
    textAlign: "right",
  },
});

export type LineItem = {
  name: string;
  detail?: string;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
};

export type LineItemTableHeaders = {
  description: string;
  qty: string;
  rate: string;
  amount: string;
};

export type LineItemTableProps = {
  items: LineItem[];
  headers?: Partial<LineItemTableHeaders>;
};

const DEFAULT_HEADERS: LineItemTableHeaders = {
  description: "Description",
  qty: "Qty",
  rate: "Unit price",
  amount: "Amount",
};

/**
 * Line-item table with fixed numeric columns.
 * Returns null when `items` is empty (sparse invoices/quotes).
 */
export function LineItemTable({ items, headers }: LineItemTableProps) {
  if (items.length === 0) return null;

  const h = { ...DEFAULT_HEADERS, ...headers };

  return (
    <View style={styles.table}>
      <View style={styles.headerRow}>
        <Text style={[styles.headerText, styles.descriptionCol]}>
          {h.description}
        </Text>
        <Text style={[styles.headerText, styles.headerQty]}>{h.qty}</Text>
        <Text style={[styles.headerText, styles.headerRate]}>{h.rate}</Text>
        <Text style={[styles.headerText, styles.headerAmount]}>{h.amount}</Text>
      </View>
      {items.map((item, i) => (
        <View key={`${item.name}-${i}`} style={styles.row} wrap={false}>
          <View style={styles.descriptionCol}>
            <Text style={styles.name}>{item.name}</Text>
            {item.detail ? <Text style={styles.detail}>{item.detail}</Text> : null}
          </View>
          <Text style={styles.qtyCol}>{item.quantity}</Text>
          <Text style={styles.rateCol}>{fmt(item.unitPriceCents)}</Text>
          <Text style={styles.amountCol}>{fmt(item.lineTotalCents)}</Text>
        </View>
      ))}
    </View>
  );
}
