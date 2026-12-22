import type { SupportedLanguage } from "@/lib/locale/types";

const SPANISH_HINT =
  /\b(hola|gracias|por favor|cu[aá]nto|precio|s[ií]|ma[nñ]ana|tarde|noche|necesito|quisiera|buenos|d[ií]as|c[oó]mo|est[aá]|para|con|una|del|las|los|env[ií]ame|presupuesto|cotizaci[oó]n)\b/i;

const UKRAINIAN_HINT =
  /\b(привіт|добрий|день|дякую|будь|ласка|скільки|ціна|потрібно|завтра|сьогодні|можна|хочу|робота|послуга)\b/i;

/** Best-effort language guess from a single inbound message. Returns null when unclear. */
export function detectLanguageFromText(text: string): SupportedLanguage | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (/[\u0400-\u04FF]/.test(trimmed) || UKRAINIAN_HINT.test(trimmed)) {
    return "uk";
  }

  if (SPANISH_HINT.test(trimmed) || /[¿¡]/.test(trimmed)) {
    return "es";
  }

  return null;
}
