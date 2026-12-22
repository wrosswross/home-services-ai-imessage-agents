import type { DailyDigestData, WeeklyDigestData } from "@/lib/provider/digest-data";
import type { SupportedLanguage } from "@/lib/locale/types";
import {
  buildDailyDigestCard,
  buildWeeklyDigestBody,
  type DailyDigestCard,
} from "@/lib/locale/digest-copy";

const COLOR_FOREST = "#033b30";
const COLOR_BORDER = "#e4e4e4";
const COLOR_MUTED = "#8a8580";
const COLOR_INK = "#1f1f1f";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function moreJobsLabel(count: number, language: SupportedLanguage): string {
  if (language === "es") return `y ${count} más`;
  if (language === "uk") return `і ще ${count}`;
  return `and ${count} more`;
}

function waitingLabel(language: SupportedLanguage): string {
  if (language === "es") return "Pendiente";
  if (language === "uk") return "Очікує";
  return "Waiting";
}

function villageFooter(): string {
  return (
    `<p style="margin:24px 0 0 0;padding-top:16px;border-top:1px solid ${COLOR_BORDER};` +
    `color:${COLOR_MUTED};font-size:11px;font-style:italic;">` +
    `Village · <a href="https://village.example.com" style="color:${COLOR_MUTED};text-decoration:underline;">` +
    `village.example.com</a></p>`
  );
}

function ctaButton(label: string, url: string): string {
  return (
    `<p style="margin:20px 0 0 0;">` +
    `<a href="${escapeHtml(url)}" style="display:inline-block;background:${COLOR_FOREST};color:#ffffff;` +
    `padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px;">` +
    `${escapeHtml(label)}</a></p>`
  );
}

function rowList(items: string[]): string {
  if (items.length === 0) return "";
  const rows = items
    .map(
      (item) =>
        `<tr><td style="padding:4px 0;font-size:14px;line-height:1.45;color:${COLOR_INK};">` +
        `${escapeHtml(item)}</td></tr>`,
    )
    .join("");
  return `<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">${rows}</table>`;
}

function wrapCard(inner: string): string {
  return (
    `<div style="font-family:Arial,sans-serif;color:${COLOR_INK};max-width:560px;` +
    `margin:0 auto;line-height:1.5;">${inner}${villageFooter()}</div>`
  );
}

function dailyCardHtml(card: DailyDigestCard, language: SupportedLanguage): string {
  const parts: string[] = [];
  parts.push(
    `<p style="margin:0 0 16px 0;font-size:16px;font-weight:600;color:${COLOR_INK};">` +
      `${escapeHtml(card.headline)}</p>`,
  );

  if (card.jobLines.length > 0) {
    parts.push(rowList(card.jobLines));
    if (card.moreJobs > 0) {
      parts.push(
        `<p style="margin:8px 0 16px 0;color:${COLOR_MUTED};font-size:13px;">` +
          `${escapeHtml(moreJobsLabel(card.moreJobs, language))}</p>`,
      );
    } else {
      parts.push(`<div style="height:12px;"></div>`);
    }
  }

  if (card.waitingLines.length > 0) {
    parts.push(
      `<p style="margin:8px 0 6px 0;font-size:11px;font-weight:600;color:${COLOR_MUTED};` +
        `text-transform:uppercase;letter-spacing:0.05em;">` +
        `${escapeHtml(waitingLabel(language))}</p>`,
    );
    parts.push(rowList(card.waitingLines));
  }

  parts.push(ctaButton(card.ctaLabel, card.ctaUrl));
  return wrapCard(parts.join(""));
}

export function buildDailyDigestHtml(
  data: DailyDigestData,
  language: SupportedLanguage,
): string {
  return dailyCardHtml(buildDailyDigestCard(data, language), language);
}

function weeklyTextToHtml(bodyText: string): string {
  const paragraphs = bodyText.split(/\n\n+/);
  return paragraphs
    .map((para) => {
      const lines = para.split("\n");
      const htmlLines = lines
        .map((line) => escapeHtml(line.replace(/^\s+/, "")))
        .join("<br>");
      return `<p style="margin:0 0 12px 0;font-size:14px;color:${COLOR_INK};">${htmlLines}</p>`;
    })
    .join("");
}

export function buildWeeklyDigestHtml(
  data: WeeklyDigestData,
  language: SupportedLanguage,
): string {
  return wrapCard(weeklyTextToHtml(buildWeeklyDigestBody(data, language)));
}
