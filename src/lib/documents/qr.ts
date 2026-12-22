import QRCode from "qrcode";

import { colors } from "./theme";

/**
 * Generate a PNG data URI for a QR code pointing at `url`.
 * Dark modules use theme navy so the code matches document chrome.
 */
export async function generateQrDataUri(url: string): Promise<string> {
  return QRCode.toDataURL(url, {
    type: "image/png",
    margin: 1,
    width: 200,
    color: {
      dark: colors.navy,
      light: colors.white,
    },
  });
}
