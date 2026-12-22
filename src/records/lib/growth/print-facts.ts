/**
 * Print facts Claude needs to lay out a piece. EDDM sizes are from the USPS
 * Quick Service Guide 140 (pe.usps.com/text/qsg300/q140.htm), checked Oct 2026.
 */
export const PRINT_FACTS = {
  doorHanger:
    "Standard door hanger: 4.25 x 11 in with a die-cut hole near the top (about 1.25 in) that slips over a knob. Keep text and the QR 0.25 in inside the trim and clear of the hole.",
  mailboxRule:
    "Federal law (18 U.S.C. 1725) bars putting anything without postage in or on a mailbox. Door hangers go on doors, never mailboxes.",
  eddmPostcard:
    "USPS Every Door Direct Mail Retail pieces must be at least 5 x 3.5 in and 0.007 in thick, and at least one side must be longer than 10.5 in, taller than 6.125 in, or thicker than 0.25 in. Max 15 x 12 in, 0.75 in thick, 3.3 oz. Common sizes that qualify: 6.25 x 9, 6.25 x 11, 8.5 x 11. A plain 4 x 6 postcard does not qualify. Each piece carries the EDDM Retail indicia. Source: pe.usps.com/text/qsg300/q140.htm.",
  everyPiece:
    "Put the QR code and the booking link on every piece. Print the QR at least 1 in square with a white border.",
  resolution:
    "Print at 300 dpi. If logo.lowResolutionWarning is set, tell the owner before they print.",
} as const;
