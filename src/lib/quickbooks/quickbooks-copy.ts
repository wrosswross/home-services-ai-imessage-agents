// Owner-facing copy for QuickBooks Needs You items: one item per decision,
// grouped by cause, so one item turned off in QuickBooks that holds five
// invoices is one item. Plain words, no em dashes,
// no reply keywords. Never texted: the owner reads it in Needs You.

import type { SupportedLanguage } from "@/lib/locale/types";

export type QuickBooksCause =
  | "customer_pick"
  | "customer_failed"
  | "customer_off"
  | "item_off"
  | "no_customer"
  | "invoice_rejected"
  | "payment_rejected";

export type QuickBooksInvoiceRef = {
  id: string;
  number: string;
  customerName: string;
  totalCents: number;
};

type CauseCopy = { title: string; preview: string };

type QuickBooksCopy = {
  cause: Record<QuickBooksCause, CauseCopy>;
  /** "Invoice VLG-0063 ($95)" for one, "Invoices VLG-0063 and VLG-0064" for more. */
  oneInvoice: string;
  manyInvoices: string;
  and: string;
  /** Verb agreement for one invoice and for more. */
  waitsOne: string;
  waitsMany: string;
  cantGoOne: string;
  cantGoMany: string;
  saidLine: string;
  someone: string;
};

// {name}: the customer or item. {invoices}: oneInvoice or manyInvoices.
// {waits}/{cantGo}: the verb for one or many. {detail}: QuickBooks' own words.
export const QUICKBOOKS_COPY: Record<SupportedLanguage, QuickBooksCopy> = {
  en: {
    cause: {
      customer_pick: {
        title: "Which {name}?",
        preview:
          "Two customers in QuickBooks have this name. {invoices} {waits} until you pick on the QuickBooks screen.",
      },
      customer_failed: {
        title: "QuickBooks didn't take {name}",
        preview: "{invoices} {waits} for this customer.",
      },
      customer_off: {
        title: "{name} is turned off in QuickBooks",
        preview: "{invoices} {cantGo} until they're turned back on.",
      },
      item_off: {
        title: "{name} is turned off in QuickBooks",
        preview: "{invoices} {cantGo} until it's turned back on.",
      },
      no_customer: {
        title: "Add a customer to send this to QuickBooks",
        preview: "{invoices} {cantGo} without one.",
      },
      invoice_rejected: {
        title: "QuickBooks didn't take an invoice",
        preview: "{invoices}.{said}",
      },
      payment_rejected: {
        title: "QuickBooks didn't take a payment",
        preview: "Payment for {invoices}.{said}",
      },
    },
    oneInvoice: "Invoice {number} for {customer} ({amount})",
    manyInvoices: "Invoices {list}",
    and: "and",
    waitsOne: "waits",
    waitsMany: "wait",
    cantGoOne: "can't go",
    cantGoMany: "can't go",
    saidLine: " QuickBooks said: {detail}",
    someone: "this customer",
  },
  es: {
    cause: {
      customer_pick: {
        title: "¿Cuál {name}?",
        preview:
          "Dos clientes en QuickBooks tienen este nombre. {invoices} {waits} hasta que elijas en la pantalla de QuickBooks.",
      },
      customer_failed: {
        title: "QuickBooks no aceptó a {name}",
        preview: "{invoices} {waits} a este cliente.",
      },
      customer_off: {
        title: "{name} está desactivado en QuickBooks",
        preview: "{invoices} no {cantGo} hasta que lo vuelvan a activar.",
      },
      item_off: {
        title: "{name} está desactivado en QuickBooks",
        preview: "{invoices} no {cantGo} hasta que lo vuelvan a activar.",
      },
      no_customer: {
        title: "Agrega un cliente para enviar esto a QuickBooks",
        preview: "{invoices} no {cantGo} sin uno.",
      },
      invoice_rejected: {
        title: "QuickBooks no aceptó una factura",
        preview: "{invoices}.{said}",
      },
      payment_rejected: {
        title: "QuickBooks no aceptó un pago",
        preview: "Pago de {invoices}.{said}",
      },
    },
    oneInvoice: "La factura {number} de {customer} ({amount})",
    manyInvoices: "Las facturas {list}",
    and: "y",
    waitsOne: "espera",
    waitsMany: "esperan",
    cantGoOne: "puede enviarse",
    cantGoMany: "pueden enviarse",
    saidLine: " QuickBooks dijo: {detail}",
    someone: "este cliente",
  },
  uk: {
    cause: {
      customer_pick: {
        title: "Який саме {name}?",
        preview:
          "У QuickBooks два клієнти з таким ім'ям. {invoices} {waits}, доки ви не оберете на екрані QuickBooks.",
      },
      customer_failed: {
        title: "QuickBooks не прийняв {name}",
        preview: "{invoices} {waits} на цього клієнта.",
      },
      customer_off: {
        title: "{name} вимкнено в QuickBooks",
        preview: "{invoices} не {cantGo}, доки його не ввімкнуть.",
      },
      item_off: {
        title: "{name} вимкнено в QuickBooks",
        preview: "{invoices} не {cantGo}, доки її не ввімкнуть.",
      },
      no_customer: {
        title: "Додайте клієнта, щоб надіслати це в QuickBooks",
        preview: "{invoices} не {cantGo} без клієнта.",
      },
      invoice_rejected: {
        title: "QuickBooks не прийняв рахунок",
        preview: "{invoices}.{said}",
      },
      payment_rejected: {
        title: "QuickBooks не прийняв платіж",
        preview: "Платіж за {invoices}.{said}",
      },
    },
    oneInvoice: "Рахунок {number} для {customer} ({amount})",
    manyInvoices: "Рахунки {list}",
    and: "і",
    waitsOne: "чекає",
    waitsMany: "чекають",
    cantGoOne: "може піти",
    cantGoMany: "можуть піти",
    saidLine: " QuickBooks відповів: {detail}",
    someone: "цей клієнт",
  },
};

const fill = (template: string, values: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

export function formatUsd(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
}

const joinList = (items: string[], and: string): string =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} ${and} ${items[items.length - 1]}`;

/** Intuit's detail is English and can be long: one line, no dashes, capped. */
const cleanDetail = (detail: string | null): string | null => {
  const line = detail?.replace(/[–—]/g, ",").replace(/\s+/g, " ").trim();
  if (!line) return null;
  const capped =
    line.length > 160 ? `${line.slice(0, 157).trimEnd()}...` : line;
  return /[.!?]$/.test(capped) ? capped : `${capped}.`;
};

/** Title and preview for one cause's item, listing every invoice it holds. */
export function quickBooksTaskCopy(input: {
  language: SupportedLanguage;
  cause: QuickBooksCause;
  name: string | null;
  detail: string | null;
  invoices: readonly QuickBooksInvoiceRef[];
}): { title: string; preview: string } {
  const copy = QUICKBOOKS_COPY[input.language] ?? QUICKBOOKS_COPY.en;
  const many = input.invoices.length > 1;
  const first = input.invoices[0];
  const invoices = many
    ? fill(copy.manyInvoices, {
        list: joinList(
          input.invoices.map((row) => row.number),
          copy.and,
        ),
      })
    : first
      ? fill(copy.oneInvoice, {
          number: first.number,
          customer: first.customerName.trim() || copy.someone,
          amount: formatUsd(first.totalCents),
        })
      : "";
  const detail = cleanDetail(input.detail);
  const values = {
    name: input.name?.trim() || first?.customerName.trim() || copy.someone,
    invoices,
    waits: many ? copy.waitsMany : copy.waitsOne,
    cantGo: many ? copy.cantGoMany : copy.cantGoOne,
    said: detail ? fill(copy.saidLine, { detail }) : "",
  };
  const cause = copy.cause[input.cause];
  return {
    title: fill(cause.title, values).slice(0, 200),
    preview: fill(cause.preview, values).slice(0, 500),
  };
}
