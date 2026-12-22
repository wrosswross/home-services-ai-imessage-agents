import React from "react";
import { Image, Link, StyleSheet, Text, View } from "@react-pdf/renderer";

import {
  colors,
  formatPhone,
  initials,
  logoSize,
  space,
  type,
  weights,
} from "../theme";

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: space.xxl,
  },
  left: {
    flexDirection: "row",
    alignItems: "flex-start",
    flex: 1,
    paddingRight: space.lg,
  },
  logo: {
    width: logoSize,
    height: logoSize,
    borderRadius: 8,
    objectFit: "cover",
  },
  initialsBox: {
    width: logoSize,
    height: logoSize,
    borderRadius: 8,
    backgroundColor: colors.navy,
    justifyContent: "center",
    alignItems: "center",
  },
  initialsText: {
    color: colors.white,
    fontSize: type.total,
    fontWeight: weights.medium,
  },
  identity: {
    marginLeft: space.md,
    flex: 1,
  },
  businessName: {
    fontSize: type.businessName,
    fontWeight: weights.medium,
    color: colors.navy,
    marginBottom: 2,
  },
  businessLink: {
    color: colors.navy,
    textDecoration: "none",
  },
  contactLine: {
    fontSize: type.label,
    color: colors.muted,
    marginTop: 2,
  },
  contactLink: {
    fontSize: type.label,
    color: colors.muted,
    textDecoration: "none",
    marginTop: 2,
  },
  right: {
    alignItems: "flex-end",
  },
  documentLabel: {
    fontSize: type.label,
    fontWeight: weights.medium,
    color: colors.navy,
    textTransform: "uppercase",
    letterSpacing: 1.2,
  },
  documentNumber: {
    fontSize: type.docNumber,
    fontWeight: weights.medium,
    color: colors.text,
    marginTop: 4,
  },
});

export type DocumentHeaderProps = {
  businessName: string;
  phone?: string;
  email?: string;
  cityState?: string;
  licenseNumber?: string;
  logoUrl?: string;
  providerUrl?: string;
  documentLabel: string;
  documentNumber?: string;
};

function telHref(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `tel:+1${digits}`;
  if (digits.length === 11 && digits[0] === "1") return `tel:+${digits}`;
  if (phone.startsWith("+")) return `tel:${phone.replace(/[^\d+]/g, "")}`;
  return `tel:${digits || phone}`;
}

/** Business identity left, document label/number right. Optional lines collapse. */
export function DocumentHeader({
  businessName,
  phone,
  email,
  cityState,
  licenseNumber,
  logoUrl,
  providerUrl,
  documentLabel,
  documentNumber,
}: DocumentHeaderProps) {
  const displayPhone = phone ? formatPhone(phone) : "";

  return (
    <View style={styles.row}>
      <View style={styles.left}>
        {logoUrl ? (
          providerUrl ? (
            <Link src={providerUrl} style={{ textDecoration: "none" }}>
              {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image has no alt */}
              <Image src={logoUrl} style={styles.logo} />
            </Link>
          ) : (
            // eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image has no alt
            <Image src={logoUrl} style={styles.logo} />
          )
        ) : providerUrl ? (
          <Link src={providerUrl} style={{ textDecoration: "none" }}>
            <View style={styles.initialsBox}>
              <Text style={styles.initialsText}>{initials(businessName)}</Text>
            </View>
          </Link>
        ) : (
          <View style={styles.initialsBox}>
            <Text style={styles.initialsText}>{initials(businessName)}</Text>
          </View>
        )}
        <View style={styles.identity}>
          <Text style={styles.businessName}>
            {providerUrl ? (
              <Link src={providerUrl} style={styles.businessLink}>
                {businessName}
              </Link>
            ) : (
              businessName
            )}
          </Text>
          {displayPhone ? (
            <Link src={telHref(phone!)} style={styles.contactLink}>
              {displayPhone}
            </Link>
          ) : null}
          {email ? (
            <Link src={`mailto:${email}`} style={styles.contactLink}>
              {email}
            </Link>
          ) : null}
          {cityState ? (
            <Text style={styles.contactLine}>{cityState}</Text>
          ) : null}
          {licenseNumber ? (
            <Text style={styles.contactLine}>License #{licenseNumber}</Text>
          ) : null}
        </View>
      </View>
      <View style={styles.right}>
        <Text style={styles.documentLabel}>{documentLabel}</Text>
        {documentNumber ? (
          <Text style={styles.documentNumber}>{documentNumber}</Text>
        ) : null}
      </View>
    </View>
  );
}
