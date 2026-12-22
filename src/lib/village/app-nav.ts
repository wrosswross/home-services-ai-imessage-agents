// Where things live in the Village app, for any prompt or tool text that tells
// a provider where to tap. Vinny invented paths ("Profile > Embed", "Get Work >
// Forms") when prompts named screens loosely, so every path a prompt gives
// comes from here.
//
// These mirror the app's nav as shipped with default flags (ia-shell
// on, settings-redesign off). It is a separate repo, so CI cannot check them;
// re-read these files when the app's nav changes:
// - src/lib/nav/ia.ts: sidebar rows and the phone's More drawer, labels in
//   src/i18n/messages/en.json under DashboardShell ("Booking page", "Get work",
//   "Crew", "Settings", "More", "Account & settings")
// - src/components/dashboard/booking-page/booking-page.tsx and
//   distribution-panel.tsx: the Sections and Distribution tabs, Embed row
//   (en.json BookingPage.tabs, BookingPage.distribution.embed)
// - src/components/dashboard/booking-page/sections.ts: the section rows,
//   including "Profile picture, header & intro", "Services & pricing",
//   "Portfolio" and "Referral offer" (en.json BookingPage.sections.*)
// - src/components/dashboard/profile/embed-builder-page.tsx and
//   quote-quiz-card.tsx: the Instant quote form card, first on the Embed page,
//   and its "Turn on instant quotes" button (en.json QuoteQuiz.card)
// - src/app/[locale]/(provider)/forms/page.tsx: Get work, where lead forms
//   live (en.json Forms.pageTitle, Forms.createCapture)
// - src/components/dashboard/settings/account/account-destination.tsx and
//   customer-communications/customer-communications-entry.tsx: Settings,
//   Customer communications (en.json Settings.customerCommunications.title)
// - src/components/dashboard/home/desktop-crew-tab.tsx: Crew sections Team,
//   Payroll, Settings (en.json DashboardHome.crew.sectionPayroll)
// - src/components/dashboard/shell/page-header.tsx and notifications-bell.tsx:
//   the bell on every page header, with its Needs You tab

export const APP_NAV_PATHS = {
  bookingPage: ["Booking page"],
  /** Banner (cover photo), profile picture and intro. */
  bookingPageHeader: ["Booking page", "Profile picture, header & intro"],
  /** Service photos, add-ons, and everything else about a service. */
  bookingPageServices: ["Booking page", "Services & pricing"],
  /** Before and after projects and short clips. */
  bookingPagePortfolio: ["Booking page", "Portfolio"],
  /** Turn on referral credit. */
  bookingPageReferral: ["Booking page", "Referral offer"],
  /** The Instant quote form card is the first thing on the Embed page. */
  instantQuoteForm: ["Booking page", "Distribution", "Embed"],
  /** Embed code for the calendar, services menu or portfolio on their own site. */
  websiteEmbed: ["Booking page", "Distribution", "Embed"],
  /** Lead forms for their own website (Lite and Pro; the row is hidden otherwise). */
  leadForms: ["Get work"],
  customerMessaging: ["Settings", "Customer communications"],
  crewPayroll: ["Crew", "Payroll"],
  /** Crew schedule: jobs live in Calendar's day view; Jobs is not a nav row. */
  crewSchedule: ["Calendar"],
  needsYou: ["the bell at the top of any page", "Needs You"],
} as const satisfies Record<string, readonly string[]>;

export type AppNavPathKey = keyof typeof APP_NAV_PATHS;

/** "Booking page > Distribution > Embed". */
export function appNavPath(key: AppNavPathKey): string {
  return APP_NAV_PATHS[key].join(" > ");
}

// Phone layout: bottom tabs are Calendar, Chat, Create, Money, More; every
// other row sits in the More drawer, and the Settings row is labeled
// "Account & settings" there.
export const APP_NAV_PHONE_NOTE =
  "On a phone, everything except Calendar, Chat and Money is under More (bottom right), and Settings is called Account & settings there.";

/**
 * Prompt block for agents that answer "where is X in the app?". Paths only
 * from APP_NAV_PATHS so a reply never names a screen that does not exist.
 */
export function buildAppNavPromptBlock(): string {
  return `## Finding things in the Village app

When they ask where something is in the app, use these paths exactly. Never make up a menu path or a screen name. If what they want is not listed, say you are not sure where it is in the app, and do it for them by text if one of your tools can.
- Instant quote form: ${appNavPath("instantQuoteForm")}. The Instant quote form card is at the top of that page: pick the trade, set the price ranges, then tap Turn on instant quotes. It is not under Get work.
- Put their calendar, services or portfolio on their own website: ${appNavPath("websiteEmbed")}.
- Lead forms for their website (Lite and Pro): ${appNavPath("leadForms")}.
- Booking page sections (header, services and prices, hours, photos, FAQs and more): ${appNavPath("bookingPage")}. Referral credit: ${appNavPath("bookingPageReferral")}.
- Banner (cover photo), profile picture and intro: ${appNavPath("bookingPageHeader")}.
- Photos on a service, and add-ons: ${appNavPath("bookingPageServices")}.
- Before and after photos and short clips: ${appNavPath("bookingPagePortfolio")}.
- Which messages Village sends their customers: ${appNavPath("customerMessaging")}.
- What they owe their crew: ${appNavPath("crewPayroll")}.
- Needs You: ${appNavPath("needsYou")}.
- ${APP_NAV_PHONE_NOTE}`;
}
