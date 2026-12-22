import React from "react";
import { StyleSheet, Text, View } from "@react-pdf/renderer";

import { colors, space, type, weights } from "../theme";

const styles = StyleSheet.create({
  block: {
    marginBottom: space.xxl,
  },
  label: {
    fontSize: type.label,
    color: colors.muted,
    marginBottom: 4,
  },
  name: {
    fontSize: type.lineItem,
    fontWeight: weights.medium,
    color: colors.text,
  },
  line: {
    fontSize: type.label,
    color: colors.muted,
    marginTop: 2,
  },
});

export type PartyBlockProps = {
  label: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
};

/** Bill-to / Prepared-for block. Optional contact lines collapse entirely. */
export function PartyBlock({
  label,
  name,
  phone,
  email,
  address,
}: PartyBlockProps) {
  return (
    <View style={styles.block}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.name}>{name}</Text>
      {phone ? <Text style={styles.line}>{phone}</Text> : null}
      {email ? <Text style={styles.line}>{email}</Text> : null}
      {address ? <Text style={styles.line}>{address}</Text> : null}
    </View>
  );
}
