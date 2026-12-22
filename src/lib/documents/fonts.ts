import path from "node:path";

import { Font } from "@react-pdf/renderer";

let registered = false;

/** Idempotent Inter Tight registration for document PDFs (weights 400 + 500 only). */
export function registerDocumentFonts(): void {
  if (registered) return;
  registered = true;

  const fontsDir = path.join(process.cwd(), "src/lib/documents/fonts");

  Font.register({
    family: "Inter Tight",
    fonts: [
      { src: path.join(fontsDir, "InterTight-400.ttf"), fontWeight: 400 },
      { src: path.join(fontsDir, "InterTight-500.ttf"), fontWeight: 500 },
    ],
  });

  // No hyphenation dictionary for Inter Tight; keep words whole so breaks
  // only happen at spaces.
  Font.registerHyphenationCallback((word) => [word]);
}
