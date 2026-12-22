import React, { type ReactNode } from "react";
import { Document, Page, StyleSheet, Text } from "@react-pdf/renderer";

import { registerDocumentFonts } from "../fonts";
import { colors, fontFamily, page, type, weights } from "../theme";

registerDocumentFonts();

const styles = StyleSheet.create({
  page: {
    paddingTop: page.marginTop,
    paddingBottom: page.marginBottom,
    paddingLeft: page.marginLeft,
    paddingRight: page.marginRight,
    fontFamily,
    fontWeight: weights.regular,
    fontSize: type.lineItem,
    color: colors.text,
    backgroundColor: colors.white,
  },
  runningHeader: {
    position: "absolute",
    top: page.runningHeaderOffset,
    left: page.marginLeft,
    right: page.marginRight,
    fontSize: type.footer,
    color: colors.muted,
  },
});

export type DocumentShellProps = {
  children: ReactNode;
  footer: ReactNode;
  /**
   * Shown at the top of continuation pages only (page 2+).
   * Keeps multi-page invoices identifiable without repeating the full header block.
   */
  runningHeader?: string;
};

/** LETTER page shell with Inter Tight and theme margins. */
export function DocumentShell({
  children,
  footer,
  runningHeader,
}: DocumentShellProps) {
  return (
    <Document>
      <Page size={page.size} style={styles.page} wrap>
        {runningHeader ? (
          <Text
            style={styles.runningHeader}
            fixed
            render={({ pageNumber }) =>
              pageNumber > 1 ? runningHeader : ""
            }
          />
        ) : null}
        {children}
        {footer}
      </Page>
    </Document>
  );
}
