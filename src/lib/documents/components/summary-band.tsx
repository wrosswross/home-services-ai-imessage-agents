import React from "react";
import { StyleSheet, Text, View } from "@react-pdf/renderer";

import { colors, space, type, weights } from "../theme";

const styles = StyleSheet.create({
  band: {
    backgroundColor: colors.band,
    borderRadius: 8,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: space.xxl,
  },
  headlineBlock: {
    flex: 1,
    paddingRight: space.lg,
  },
  headlineLabel: {
    fontSize: type.label,
    color: colors.muted,
    marginBottom: 4,
  },
  headlineValue: {
    fontSize: type.headline,
    fontWeight: weights.medium,
    color: colors.navy,
  },
  headlineValueMuted: {
    color: colors.muted,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.xl,
  },
  metaPair: {
    alignItems: "flex-end",
  },
  metaLabel: {
    fontSize: type.label,
    color: colors.muted,
    marginBottom: 2,
  },
  metaValue: {
    fontSize: type.label,
    color: colors.text,
    fontWeight: weights.medium,
  },
  badge: {
    borderRadius: 999,
    paddingVertical: 4,
    paddingHorizontal: 10,
    marginLeft: space.md,
  },
  badgeText: {
    fontSize: type.footer,
    fontWeight: weights.medium,
  },
});

const badgeToneStyles = {
  success: { backgroundColor: colors.successBg, color: colors.success },
  warning: { backgroundColor: colors.warningBg, color: colors.warning },
  danger: { backgroundColor: colors.dangerBg, color: colors.danger },
  neutral: { backgroundColor: colors.neutralBg, color: colors.neutral },
} as const;

export type SummaryBandBadgeTone = keyof typeof badgeToneStyles;

export type SummaryBandProps = {
  headlineLabel: string;
  headlineValue: string;
  headlineMuted?: boolean;
  meta: Array<{ label: string; value: string }>;
  badge?: { text: string; tone: SummaryBandBadgeTone };
};

/** Filled summary band: headline figure, up to three meta pairs, optional badge. */
export function SummaryBand({
  headlineLabel,
  headlineValue,
  headlineMuted,
  meta,
  badge,
}: SummaryBandProps) {
  const visibleMeta = meta.filter((m) => Boolean(m.value)).slice(0, 3);

  return (
    <View style={styles.band}>
      <View style={styles.headlineBlock}>
        <Text style={styles.headlineLabel}>{headlineLabel}</Text>
        <Text
          style={[
            styles.headlineValue,
            headlineMuted ? styles.headlineValueMuted : {},
          ]}
        >
          {headlineValue}
        </Text>
      </View>
      <View style={styles.metaRow}>
        {visibleMeta.map((m) => (
          <View key={`${m.label}:${m.value}`} style={styles.metaPair}>
            <Text style={styles.metaLabel}>{m.label}</Text>
            <Text style={styles.metaValue}>{m.value}</Text>
          </View>
        ))}
        {badge ? (
          <View
            style={[
              styles.badge,
              { backgroundColor: badgeToneStyles[badge.tone].backgroundColor },
            ]}
          >
            <Text
              style={[
                styles.badgeText,
                { color: badgeToneStyles[badge.tone].color },
              ]}
            >
              {badge.text}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}
