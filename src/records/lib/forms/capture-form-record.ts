import type { CaptureForm, CaptureFormVersion } from "@/records/db/client";
import { providerDisplayName } from "@/records/lib/provider/display-name";
import {
  captureFormSlug,
  captureHostedPath,
  defaultCustomerHeadline,
  parseCaptureSnapshot,
  type CaptureFormSnapshot,
} from "./capture-snapshot";

/** Prisma select for the same identity storefront and SMS already use. */
export const CAPTURE_PROVIDER_NAME_SELECT = {
  businessName: true,
  user: { select: { firstName: true, lastName: true } },
} as const;

export type CaptureProviderNameProfile = {
  businessName?: string | null;
  user?: { firstName?: string | null; lastName?: string | null } | null;
};

/** Business name, then first + last, then "your provider". */
export function captureHeadlineProviderName(
  profile: CaptureProviderNameProfile | null | undefined,
): string {
  return providerDisplayName({
    businessName: profile?.businessName,
    firstName: profile?.user?.firstName,
    lastName: profile?.user?.lastName,
    fallback: "your provider",
  });
}

export type CaptureFormListRow = {
  id: string;
  name: string;
  status: string;
  testMode: boolean;
  currentPublishedVersionId: string | null;
  hostedPath: string;
};

export type CaptureFormDetail = CaptureFormListRow & {
  webhookUrl: string | null;
  webhookSecretSet: boolean;
  draftSnapshot: CaptureFormSnapshot;
  versions: Array<{ id: string; publishedAt: string }>;
  publicSlug: string;
  businessName: string | null;
};

export function serializeCaptureFormListRow(
  form: Pick<
    CaptureForm,
    "id" | "name" | "status" | "testMode" | "currentPublishedVersionId"
  >,
): CaptureFormListRow {
  return {
    id: form.id,
    name: form.name,
    status: form.status,
    testMode: form.testMode,
    currentPublishedVersionId: form.currentPublishedVersionId,
    hostedPath: captureHostedPath(form.id),
  };
}

export function serializeCaptureFormDetail(
  form: CaptureForm & { versions?: CaptureFormVersion[] },
  businessName: string | null = null,
): CaptureFormDetail {
  return {
    ...serializeCaptureFormListRow(form),
    webhookUrl: form.webhookUrl,
    webhookSecretSet: Boolean(form.webhookSecret),
    draftSnapshot: parseCaptureSnapshot(form.draftSnapshot, defaultCustomerHeadline(businessName ?? "")),
    versions: (form.versions ?? [])
      .slice()
      .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
      .map((version) => ({
        id: version.id,
        publishedAt: version.publishedAt.toISOString(),
      })),
    publicSlug: captureFormSlug(form.name),
    businessName,
  };
}
