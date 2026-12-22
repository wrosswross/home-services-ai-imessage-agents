// Parse a shared contacts file (.vcf). iPhone users can select several
// contacts and share them as one file; that is the fastest way to bring a
// customer list over by text.

export type VCardContact = {
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
};

// vCard folds long lines: a line starting with a space or tab continues the previous one.
function unfold(text: string): string[] {
  return text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
}

function unescape(value: string): string {
  return value
    .replace(/\\n/gi, " ")
    .replace(/\\([,;\\])/g, "$1")
    .trim();
}

/** Property name without parameters: "TEL;type=CELL" -> "TEL". "item1.ADR" -> "ADR". */
function propName(key: string): string {
  const base = key.split(";")[0]!.toUpperCase();
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1) : base;
}

function formatAdr(value: string): string | null {
  // ADR: PO box; extended; street; city; region; postal code; country
  const parts = value.split(";").map(unescape);
  const [, , street, city, region, postal] = parts;
  const line = [street, city, [region, postal].filter(Boolean).join(" ")]
    .filter((p) => p && p.length > 0)
    .join(", ");
  return line || null;
}

export function parseVCards(text: string): VCardContact[] {
  const contacts: VCardContact[] = [];
  let current: Partial<VCardContact> & { n?: string } | null = null;

  for (const line of unfold(text)) {
    const trimmed = line.trim();
    if (/^BEGIN:VCARD$/i.test(trimmed)) {
      current = {};
      continue;
    }
    if (/^END:VCARD$/i.test(trimmed)) {
      const name = current?.name || current?.n || current?.phone || current?.email;
      if (current && name) {
        contacts.push({
          name,
          phone: current.phone ?? null,
          email: current.email ?? null,
          address: current.address ?? null,
          notes: current.notes ?? null,
        });
      }
      current = null;
      continue;
    }
    if (!current) continue;
    const colon = trimmed.indexOf(":");
    if (colon < 0) continue;
    const prop = propName(trimmed.slice(0, colon));
    const value = trimmed.slice(colon + 1);

    if (prop === "FN") current.name = unescape(value);
    else if (prop === "N" && !current.n) {
      const [last, first] = value.split(";").map(unescape);
      current.n = [first, last].filter(Boolean).join(" ");
    } else if (prop === "TEL" && !current.phone) current.phone = unescape(value).replace(/^tel:/i, "");
    else if (prop === "EMAIL" && !current.email) current.email = unescape(value);
    else if (prop === "ADR" && !current.address) current.address = formatAdr(value);
    else if (prop === "NOTE" && !current.notes) current.notes = unescape(value);
    else if (prop === "ORG" && !current.name && !current.n) current.n = unescape(value.split(";")[0]!);
  }
  return contacts;
}
