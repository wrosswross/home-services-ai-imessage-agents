import type { QboAccount } from "@/records/lib/quickbooks/api";

/**
 * Village's picks on the confirm screen. It asks only when it can't pick:
 * two or more bank accounts (or none), or no income account named Services
 * or Sales.
 */

export type QboPick = { id: string; name: string } | null;

export function bankAccounts(accounts: readonly QboAccount[]): QboAccount[] {
  return accounts.filter((account) => account.accountType === "Bank");
}

export function incomeAccounts(accounts: readonly QboAccount[]): QboAccount[] {
  return accounts.filter((account) => account.accountType === "Income");
}

/** The only bank account, else no pick. */
export function pickDepositAccount(accounts: readonly QboAccount[]): QboPick {
  const banks = bankAccounts(accounts);
  const only = banks.length === 1 ? banks[0] : undefined;
  return only ? { id: only.id, name: only.name } : null;
}

/** The income account named Services, else Sales (case and spacing ignored), else no pick. */
export function pickIncomeAccount(accounts: readonly QboAccount[]): QboPick {
  const income = incomeAccounts(accounts);
  const named = (wanted: string) =>
    income.find((account) => account.name.trim().toLowerCase() === wanted);
  const match = named("services") ?? named("sales");
  return match ? { id: match.id, name: match.name } : null;
}

/** "YYYY-MM-DD" for a moment in an IANA time zone. */
export function dateKeyInZone(at: Date, timeZone: string): string {
  let zone = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    zone = "America/New_York";
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** The 1st of the month the owner connects, in the business's time zone. */
export function defaultSyncFrom(connectedAt: Date, timeZone: string): string {
  return `${dateKeyInZone(connectedAt, timeZone).slice(0, 7)}-01`;
}

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date key, not after today in the business's zone. */
export function isValidSyncFrom(value: unknown, today: string): value is string {
  if (typeof value !== "string") return false;
  const match = DATE_KEY.exec(value);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return false;
  }
  return value <= today && y >= 2000;
}

/** A date key as a UTC-midnight Date, for a `@db.Date` column. */
export function dateKeyToDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export function dateToDateKey(value: Date): string {
  return value.toISOString().slice(0, 10);
}
