export type CcHandoffBodyInput = {
  customerFirstName: string | null;
  providerFirstName: string | null;
  providerLastName: string | null;
  businessName: string;
};

function firstNameOrFallback(
  firstName: string | null,
  fallback: string,
): string {
  const trimmed = firstName?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : fallback;
}

function providerDisplayName(input: CcHandoffBodyInput): string {
  const first = input.providerFirstName?.trim();
  const last = input.providerLastName?.trim();
  if (first && last) return `${first} ${last}`;
  if (first) return first;
  return input.businessName;
}

/** Warm customer-facing copy when a provider opts into CC on an email thread. */
export function composeCcHandoffBody(input: CcHandoffBodyInput): string {
  const customerGreeting = firstNameOrFallback(input.customerFirstName, "there");
  const providerName = providerDisplayName(input);
  const businessName = input.businessName.trim() || "your service provider";

  return [
    `Hi ${customerGreeting},`,
    "",
    `${providerName} from ${businessName} is joining this email thread. I'm Village, and I help coordinate your project with them.`,
    "",
    `You'll see ${providerName} copied on messages going forward, so you can reply from your inbox and keep everyone on the same page.`,
    "",
    "Let me know if you have any questions.",
  ].join("\n");
}
