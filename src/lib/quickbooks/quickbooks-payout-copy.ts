// Owner-facing copy for QuickBooks Needs You items about Stripe payouts
//: one item per cause, listing every payout it holds. Plain
// words, no em dashes, no reply keywords. Never texted: the owner reads it in
// Needs You.

import { localeTagForLanguage } from "@/lib/locale/types";
import type { SupportedLanguage } from "@/lib/locale/types";
import { formatUsd } from "@/lib/quickbooks/quickbooks-copy";

export type QuickBooksPayoutCause =
  | "payout_not_itemized"
  | "payout_to_check"
  | "payout_failed"
  | "deposit_account"
  | "account_off"
  | "deposit_rejected";

export type QuickBooksPayoutRef = {
  id: string;
  /** Arrival day in the business's zone, "2026-11-25". */
  arrivalDate: string;
  amountCents: number;
  toCheckCount?: number;
};

type CauseCopy = { title: string; preview: string };

type PayoutCopy = {
  cause: Record<QuickBooksPayoutCause, CauseCopy>;
  /** "The $1,005.73 payout on Nov 25" for one, "Payouts on Nov 25 and Nov 27" for more. */
  onePayout: string;
  manyPayouts: string;
  and: string;
  isOne: string;
  isMany: string;
  waitsOne: string;
  waitsMany: string;
  cantGoOne: string;
  cantGoMany: string;
  itOne: string;
  itMany: string;
  saidLine: string;
  account: string;
};

// {payouts}: onePayout or manyPayouts. {is}/{waits}/{cantGo}/{it}: the word for
// one or many. {name}: the account. {detail}: QuickBooks' own words.
export const QUICKBOOKS_PAYOUT_COPY: Record<SupportedLanguage, PayoutCopy> = {
  en: {
    cause: {
      payout_not_itemized: {
        title: "Add a Stripe payout in QuickBooks",
        preview:
          "{payouts} {is} instant or manual. Add {it} in QuickBooks as one deposit.",
      },
      payout_to_check: {
        title: "Card payments to check",
        preview:
          "{payouts} had card payments with no Village invoice. They're in Card payments to check.",
      },
      payout_failed: {
        title: "A Stripe payout didn't reach your bank",
        preview:
          "{payouts} failed. Village took the matching deposit out of QuickBooks.",
      },
      deposit_account: {
        title: "Pick where Stripe payouts go",
        preview:
          "{payouts} {waits} until you pick a bank account on the QuickBooks screen.",
      },
      account_off: {
        title: "{name} is turned off in QuickBooks",
        preview: "{payouts} {cantGo} until it's turned back on.",
      },
      deposit_rejected: {
        title: "QuickBooks didn't take a deposit",
        preview: "{payouts}.{said}",
      },
    },
    onePayout: "The {amount} payout on {date}",
    manyPayouts: "Payouts on {list}",
    and: "and",
    isOne: "is",
    isMany: "are",
    waitsOne: "waits",
    waitsMany: "wait",
    cantGoOne: "can't go",
    cantGoMany: "can't go",
    itOne: "it",
    itMany: "each",
    saidLine: " QuickBooks said: {detail}",
    account: "An account",
  },
  es: {
    cause: {
      payout_not_itemized: {
        title: "Agrega una transferencia de Stripe en QuickBooks",
        preview:
          "{payouts}: pago instantáneo o manual. {it} en QuickBooks como un solo depósito.",
      },
      payout_to_check: {
        title: "Pagos con tarjeta por revisar",
        preview:
          "{payouts}: hay pagos con tarjeta sin factura de Village. Están en Card payments to check.",
      },
      payout_failed: {
        title: "Una transferencia de Stripe no llegó a tu banco",
        preview:
          "{payouts}: el dinero no llegó al banco. Village quitó el depósito de QuickBooks.",
      },
      deposit_account: {
        title: "Elige a dónde van las transferencias de Stripe",
        preview:
          "{payouts} {waits} hasta que elijas una cuenta bancaria en la pantalla de QuickBooks.",
      },
      account_off: {
        title: "{name} está desactivada en QuickBooks",
        preview: "{payouts} no {cantGo} hasta que la vuelvan a activar.",
      },
      deposit_rejected: {
        title: "QuickBooks no aceptó un depósito",
        preview: "{payouts}.{said}",
      },
    },
    onePayout: "La transferencia de Stripe de {amount} del {date}",
    manyPayouts: "Las transferencias de Stripe del {list}",
    and: "y",
    isOne: "es",
    isMany: "son",
    waitsOne: "espera",
    waitsMany: "esperan",
    cantGoOne: "puede enviarse",
    cantGoMany: "pueden enviarse",
    itOne: "Agrégala",
    itMany: "Agrega cada una",
    saidLine: " QuickBooks dijo: {detail}",
    account: "Una cuenta",
  },
  uk: {
    cause: {
      payout_not_itemized: {
        title: "Додайте виплату Stripe у QuickBooks",
        preview:
          "{payouts}: миттєва або ручна виплата. Додайте {it} у QuickBooks одним депозитом.",
      },
      payout_to_check: {
        title: "Карткові платежі для перевірки",
        preview:
          "{payouts}: є карткові платежі без рахунку Village. Вони в Card payments to check.",
      },
      payout_failed: {
        title: "Виплата Stripe не дійшла до банку",
        preview:
          "{payouts}: гроші не дійшли до банку. Village прибрав депозит з QuickBooks.",
      },
      deposit_account: {
        title: "Оберіть, куди йдуть виплати Stripe",
        preview:
          "{payouts}: {waits}, доки ви не оберете банківський рахунок на екрані QuickBooks.",
      },
      account_off: {
        title: "{name} вимкнено в QuickBooks",
        preview: "{payouts}: не {cantGo}, доки його не ввімкнуть.",
      },
      deposit_rejected: {
        title: "QuickBooks не прийняв депозит",
        preview: "{payouts}.{said}",
      },
    },
    onePayout: "Виплата {amount} за {date}",
    manyPayouts: "Виплати за {list}",
    and: "і",
    isOne: "",
    isMany: "",
    waitsOne: "чекає",
    waitsMany: "чекають",
    cantGoOne: "може піти",
    cantGoMany: "можуть піти",
    itOne: "її",
    itMany: "кожну",
    saidLine: " QuickBooks відповів: {detail}",
    account: "Рахунок",
  },
};

const fill = (template: string, values: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

const joinList = (items: string[], and: string): string =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} ${and} ${items[items.length - 1]}`;

/** "Nov 25" in the owner's language; the day is already the business's own. */
export function payoutDay(
  arrivalDate: string,
  language: SupportedLanguage,
): string {
  const at = new Date(`${arrivalDate}T12:00:00Z`);
  if (Number.isNaN(at.getTime())) return arrivalDate;
  return new Intl.DateTimeFormat(localeTagForLanguage(language), {
    // Ukrainian short months end in a period ("лист."), which reads badly mid-sentence.
    month: language === "uk" ? "long" : "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(at);
}

/** A payout below $0 reads as what Stripe took: "-$21.50". */
const signedUsd = (cents: number): string =>
  cents < 0 ? `-${formatUsd(-cents)}` : formatUsd(cents);

/** Intuit's detail is English and can be long: one line, no dashes, capped. */
const cleanDetail = (detail: string | null): string | null => {
  const line = detail
    ?.replace(/\s*[–—]\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
  if (!line) return null;
  const capped =
    line.length > 160 ? `${line.slice(0, 157).trimEnd()}...` : line;
  return /[.!?]$/.test(capped) ? capped : `${capped}.`;
};

/** Title and preview for one payout cause's item, listing every payout it holds. */
export function quickBooksPayoutTaskCopy(input: {
  language: SupportedLanguage;
  cause: QuickBooksPayoutCause;
  name: string | null;
  detail: string | null;
  payouts: readonly QuickBooksPayoutRef[];
}): { title: string; preview: string } {
  const copy =
    QUICKBOOKS_PAYOUT_COPY[input.language] ?? QUICKBOOKS_PAYOUT_COPY.en;
  const many = input.payouts.length > 1;
  const first = input.payouts[0];
  const payouts = many
    ? fill(copy.manyPayouts, {
        list: joinList(
          input.payouts.map((row) =>
            payoutDay(row.arrivalDate, input.language),
          ),
          copy.and,
        ),
      })
    : first
      ? fill(copy.onePayout, {
          amount: signedUsd(first.amountCents),
          date: payoutDay(first.arrivalDate, input.language),
        })
      : "";
  const detail = cleanDetail(input.detail);
  const values = {
    name: input.name?.trim() || copy.account,
    payouts,
    is: many ? copy.isMany : copy.isOne,
    waits: many ? copy.waitsMany : copy.waitsOne,
    cantGo: many ? copy.cantGoMany : copy.cantGoOne,
    it: many ? copy.itMany : copy.itOne,
    said: detail ? fill(copy.saidLine, { detail }) : "",
  };
  const cause = copy.cause[input.cause];
  return {
    title: fill(cause.title, values).replace(/\s+/g, " ").trim().slice(0, 200),
    preview: fill(cause.preview, values)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 500),
  };
}
