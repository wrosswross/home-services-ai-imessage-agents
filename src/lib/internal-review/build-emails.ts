// Pure builders for the internal review notification emails sent to the Village
// owner. Kept separate from the send/orchestration layer so the exact subject /
// text / HTML can be unit-tested without touching AgentMail or Prisma.
//
// These mirror the old Village-side Resend templates
// (src/lib/student-verification/notify-owner.ts and
//  src/lib/trust-documents/notify-owner.ts) so the review queue content is
// unchanged after moving delivery to comms/AgentMail.

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export type BuiltEmail = {
  subject: string;
  bodyText: string;
  bodyHtml: string;
};

// ─── Student verification ──────────────────────────────────────────────────

export type ReviewDocument = {
  label: string;
  fileName: string;
  url: string;
};

export type StudentVerificationReviewData = {
  studentName: string;
  accountEmail: string;
  schoolName: string;
  studentEmail: string;
  expectedGraduationYear: number | null;
  isMinor: boolean;
  documents: ReviewDocument[];
};

export function buildStudentVerificationEmail(
  data: StudentVerificationReviewData,
): BuiltEmail {
  const {
    studentName,
    accountEmail,
    schoolName,
    studentEmail,
    expectedGraduationYear,
    isMinor,
    documents,
  } = data;

  const subject = `Student verification — ${studentName}`;
  const gradYear = expectedGraduationYear ? String(expectedGraduationYear) : "—";

  const bodyText = [
    `${studentName} submitted student verification documents for review.`,
    "",
    `Account email: ${accountEmail}`,
    `School / University: ${schoolName}`,
    `Student email: ${studentEmail}`,
    `Expected graduation: ${gradYear}`,
    `Minor (under 18): ${isMinor ? "Yes" : "No"}`,
    "",
    "Documents:",
    ...(documents.length
      ? documents.map((d) => `- ${d.label}: ${d.fileName} — ${d.url}`)
      : ["- (none uploaded)"]),
    "",
    "If the documents check out, set users.student_status_verified = true for this account to unlock the student discount.",
    "",
    "— Village",
  ].join("\n");

  const docHtml = documents.length
    ? documents
        .map(
          (d) =>
            `<li><strong>${escapeHtml(d.label)}:</strong> <a href="${escapeHtml(d.url)}">${escapeHtml(d.fileName)}</a></li>`,
        )
        .join("")
    : "<li>(none uploaded)</li>";

  const bodyHtml = `
    <p><strong>${escapeHtml(studentName)}</strong> submitted student verification documents for review.</p>
    <table cellpadding="0" cellspacing="0" style="font-size:14px;line-height:1.6">
      <tr><td style="color:#6b7280;padding-right:12px">Account email</td><td>${escapeHtml(accountEmail)}</td></tr>
      <tr><td style="color:#6b7280;padding-right:12px">School / University</td><td>${escapeHtml(schoolName)}</td></tr>
      <tr><td style="color:#6b7280;padding-right:12px">Student email</td><td>${escapeHtml(studentEmail)}</td></tr>
      <tr><td style="color:#6b7280;padding-right:12px">Expected graduation</td><td>${escapeHtml(gradYear)}</td></tr>
      <tr><td style="color:#6b7280;padding-right:12px">Minor (under 18)</td><td>${isMinor ? "Yes" : "No"}</td></tr>
    </table>
    <p style="font-weight:600;margin-top:16px">Documents</p>
    <ul>${docHtml}</ul>
    <p style="color:#6b7280;font-size:13px">If the documents check out, set <code>users.student_status_verified = true</code> for this account to unlock the student discount.</p>
    <p style="color:#6b7280;font-size:13px">— Village</p>
  `;

  return { subject, bodyText, bodyHtml };
}

// ─── Trust document ──────────────────────────────────────────────────────────

export type TrustDocumentReviewData = {
  providerName: string;
  accountEmail: string;
  documentLabel: string;
  fileName: string;
  url: string;
};

export function buildTrustDocumentEmail(
  data: TrustDocumentReviewData,
): BuiltEmail {
  const { providerName, accountEmail, documentLabel, fileName, url } = data;

  const subject = `Trust document uploaded — ${providerName}`;

  const bodyText = [
    `${providerName} uploaded a trust document for review.`,
    "",
    `Account email: ${accountEmail}`,
    `Document type: ${documentLabel}`,
    `File: ${fileName}`,
    `Link: ${url}`,
    "",
    "Review it and, if it checks out, mark the document approved in the database.",
    "",
    "— Village",
  ].join("\n");

  const bodyHtml = `
    <p><strong>${escapeHtml(providerName)}</strong> uploaded a trust document for review.</p>
    <table cellpadding="0" cellspacing="0" style="font-size:14px;line-height:1.6">
      <tr><td style="color:#6b7280;padding-right:12px">Account email</td><td>${escapeHtml(accountEmail)}</td></tr>
      <tr><td style="color:#6b7280;padding-right:12px">Document type</td><td>${escapeHtml(documentLabel)}</td></tr>
      <tr><td style="color:#6b7280;padding-right:12px">File</td><td><a href="${escapeHtml(url)}">${escapeHtml(fileName)}</a></td></tr>
    </table>
    <p style="color:#6b7280;font-size:13px">Review it and, if it checks out, mark the document approved in the database.</p>
    <p style="color:#6b7280;font-size:13px">— Village</p>
  `;

  return { subject, bodyText, bodyHtml };
}

// ─── Unprovisioned provider (reconcile self-heal) ──────────────────────────

export type UnprovisionedProviderAlertItem = {
  providerProfileId: string;
  slug: string;
  ownerEmail: string;
  createdAt: string; // ISO 8601
};

export type UnprovisionedProviderAlertData = {
  providers: UnprovisionedProviderAlertItem[];
};

export function buildUnprovisionedProviderAlertEmail(
  data: UnprovisionedProviderAlertData,
): BuiltEmail {
  const { providers } = data;
  const count = providers.length;
  const plural = count === 1 ? "provider" : "providers";

  const subject = `Provider setup retried for ${count} ${plural}: investigate`;

  const rows = providers.map(
    (p) =>
      `- id=${p.providerProfileId} slug=${p.slug} email=${p.ownerEmail} created_at=${p.createdAt}`,
  );

  const bodyText = [
    `The hourly reconcile-provider-inboxes cron just re-emitted comms/provider.onboarded for ${count} ${plural} whose setup never finished: no preferences, or no welcome on the channel they can receive.`,
    "",
    "This is a self-healing backstop: provisioning normally happens exactly once, when the Village app emits comms/provider.onboarded on onboarding completion. Reconcile catching these means that event did not fire (or failed) for them the first time.",
    "",
    "Healed providers:",
    ...rows,
    "",
    "Please investigate why the initial emit did not reach these providers (missing INNGEST_EVENT_KEY, a transient network failure, or a bug in the onboarding save path are the usual suspects). No action is required on the providers themselves — reconcile has already re-provisioned them idempotently.",
    "",
    "— Village",
  ].join("\n");

  const rowsHtml = providers
    .map(
      (p) =>
        `<li><code>${escapeHtml(p.providerProfileId)}</code> — slug=${escapeHtml(p.slug)}, email=${escapeHtml(p.ownerEmail)}, created_at=${escapeHtml(p.createdAt)}</li>`,
    )
    .join("");

  const bodyHtml = `
    <p>The hourly <strong>reconcile-provider-inboxes</strong> cron just re-emitted <code>comms/provider.onboarded</code> for <strong>${count}</strong> ${plural} whose setup never finished: no preferences, or no welcome on the channel they can receive.</p>
    <p>This is a self-healing backstop: provisioning normally happens exactly once, when the Village app emits <code>comms/provider.onboarded</code> on onboarding completion. Reconcile catching these means that event did not fire (or failed) for them the first time.</p>
    <p style="font-weight:600;margin-top:16px">Healed providers</p>
    <ul>${rowsHtml}</ul>
    <p style="color:#6b7280;font-size:13px">Please investigate why the initial emit did not reach these providers (missing <code>INNGEST_EVENT_KEY</code>, a transient network failure, or a bug in the onboarding save path are the usual suspects). No action is required on the providers themselves — reconcile has already re-provisioned them idempotently.</p>
    <p style="color:#6b7280;font-size:13px">— Village</p>
  `;

  return { subject, bodyText, bodyHtml };
}

// ─── Parental consent ────────────────────────────────────────────────────────

export type ParentConsentRecord = {
  relationship?: string | null;
  approvedAt?: string | null;
  ipAddress?: string | null;
};

export type ParentConsentAttestationTexts = {
  parentAttestationText: string;
  providerAttestationText: string;
  documentVersion: string;
};

export type ParentConsentReviewData = {
  kind: "invitation_sent" | "consent_submitted";
  minorName: string;
  minorEmail: string;
  parentName: string;
  parentEmail: string | null;
  parentPhone: string | null;
  // Only present for consent_submitted:
  // public.provider_profiles.id: required to persist the comms-schema
  // ConsentRecord/ProviderParentLink/Actor rows against the right tenant.
  providerProfileId?: string | null;
  idPhotoUrl?: string | null;
  consentRecord?: ParentConsentRecord | null;
  consentTexts?: ParentConsentAttestationTexts | null;
};

function contactRow(label: string, value: string): string {
  return `<tr><td style="color:#6b7280;padding-right:12px">${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`;
}

export function buildParentConsentEmail(
  data: ParentConsentReviewData,
): BuiltEmail {
  const {
    kind,
    minorName,
    minorEmail,
    parentName,
    parentEmail,
    parentPhone,
  } = data;

  const parentEmailDisplay = parentEmail || "—";
  const parentPhoneDisplay = parentPhone || "—";

  if (kind === "invitation_sent") {
    const subject = `Minor signed up — parent invitation sent (${minorName})`;

    const bodyText = [
      `${minorName} (a minor) signed up for Village. A parental-consent invitation was just sent to their parent/guardian.`,
      "",
      `Minor name: ${minorName}`,
      `Minor email: ${minorEmail}`,
      `Parent/guardian: ${parentName}`,
      `Parent email: ${parentEmailDisplay}`,
      `Parent phone: ${parentPhoneDisplay}`,
      "",
      "No action needed yet — you'll get a second email with the ID photo once the parent submits consent.",
      "",
      "— Village",
    ].join("\n");

    const bodyHtml = `
      <p><strong>${escapeHtml(minorName)}</strong> (a minor) signed up for Village. A parental-consent invitation was just sent to their parent/guardian.</p>
      <table cellpadding="0" cellspacing="0" style="font-size:14px;line-height:1.6">
        ${contactRow("Minor name", minorName)}
        ${contactRow("Minor email", minorEmail)}
        ${contactRow("Parent/guardian", parentName)}
        ${contactRow("Parent email", parentEmailDisplay)}
        ${contactRow("Parent phone", parentPhoneDisplay)}
      </table>
      <p style="color:#6b7280;font-size:13px">No action needed yet — you'll get a second email with the ID photo once the parent submits consent.</p>
      <p style="color:#6b7280;font-size:13px">— Village</p>
    `;

    return { subject, bodyText, bodyHtml };
  }

  // consent_submitted
  const idPhotoUrl = data.idPhotoUrl || null;
  const record = data.consentRecord ?? null;
  const relationship = record?.relationship || "—";
  const approvedAt = record?.approvedAt || "—";
  const ipAddress = record?.ipAddress || "—";

  const subject = `Parent consent submitted — review required (${minorName})`;

  const bodyText = [
    `The parent/guardian of ${minorName} submitted parental consent and uploaded a photo ID. Please review it.`,
    "",
    `Minor name: ${minorName}`,
    `Minor email: ${minorEmail}`,
    `Parent/guardian: ${parentName}`,
    `Relationship: ${relationship}`,
    `Parent email: ${parentEmailDisplay}`,
    `Parent phone: ${parentPhoneDisplay}`,
    `Submitted at: ${approvedAt}`,
    `IP address: ${ipAddress}`,
    "",
    idPhotoUrl ? `ID photo: ${idPhotoUrl}` : "ID photo: (unavailable)",
    "",
    "Review the ID and confirm the parental consent is valid.",
    "",
    "— Village",
  ].join("\n");

  const idPhotoHtml = idPhotoUrl
    ? `<a href="${escapeHtml(idPhotoUrl)}">View uploaded ID photo</a>`
    : "(unavailable)";

  const bodyHtml = `
    <p>The parent/guardian of <strong>${escapeHtml(minorName)}</strong> submitted parental consent and uploaded a photo ID. Please review it.</p>
    <table cellpadding="0" cellspacing="0" style="font-size:14px;line-height:1.6">
      ${contactRow("Minor name", minorName)}
      ${contactRow("Minor email", minorEmail)}
      ${contactRow("Parent/guardian", parentName)}
      ${contactRow("Relationship", relationship)}
      ${contactRow("Parent email", parentEmailDisplay)}
      ${contactRow("Parent phone", parentPhoneDisplay)}
      ${contactRow("Submitted at", approvedAt)}
      ${contactRow("IP address", ipAddress)}
    </table>
    <p style="font-weight:600;margin-top:16px">ID photo</p>
    <p>${idPhotoHtml}</p>
    <p style="color:#6b7280;font-size:13px">Review the ID and confirm the parental consent is valid.</p>
    <p style="color:#6b7280;font-size:13px">— Village</p>
  `;

  return { subject, bodyText, bodyHtml };
}
