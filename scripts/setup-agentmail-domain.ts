// One-time script: registers village.example.com with AgentMail and prints DNS records.
// Run: pnpm setup:agentmail-domain

import { config } from "dotenv";
import { AgentMailClient } from "agentmail";

config({ path: ".env.local" });

const DOMAIN = process.argv[2] ?? "mail.village.example.com";

async function main() {
  const apiKey = process.env.AGENTMAIL_API_KEY;
  if (!apiKey) {
    console.error("AGENTMAIL_API_KEY is not set. Export it or add to .env.local.");
    process.exit(1);
  }

  const client = new AgentMailClient({ apiKey });

  console.log(`Registering domain: ${DOMAIN}\n`);
  const result = await client.domains.create({ domain: DOMAIN, feedbackEnabled: true });

  console.log("═══════════════════════════════════════════════════════════════");
  console.log(" DNS RECORDS TO ADD");
  console.log("═══════════════════════════════════════════════════════════════\n");

  if (result.records.length > 0) {
    for (const record of result.records) {
      console.log(`  Type     : ${record.type}`);
      console.log(`  Name     : ${record.name}`);
      console.log(`  Value    : ${record.value}`);
      console.log(`  Status   : ${record.status}`);
      if (record.priority != null) {
        console.log(`  Priority : ${record.priority}`);
      }
      console.log("");
    }
  } else {
    console.log("  (no records returned — domain may already be verified)\n");
  }

  console.log("═══════════════════════════════════════════════════════════════");
  console.log(" GMAIL SPF COEXISTENCE");
  console.log("═══════════════════════════════════════════════════════════════\n");
  console.log("  If this domain also uses Gmail (Google Workspace), merge SPF into ONE record:\n");
  console.log("  BEFORE: v=spf1 include:_spf.google.com ~all");
  console.log("  AFTER:  v=spf1 include:_spf.google.com include:spf.agentmail.to ~all\n");
  console.log("  WARNING: Do NOT create two separate SPF TXT records. DNS allows only one");
  console.log("  per domain. Merge them.\n");
  console.log("  NOTE: AgentMail MX priority should be a HIGHER number (lower priority) than");
  console.log("  Gmail's MX records so Gmail remains the primary mail handler.\n");

  console.log("═══════════════════════════════════════════════════════════════");
  console.log(" ROUTING OPTIONS");
  console.log("═══════════════════════════════════════════════════════════════\n");
  console.log("  Option A — Apex routing (village.example.com):");
  console.log("    All mail to *@village.example.com routes via AgentMail MX.");
  console.log("    Gmail coexistence requires careful MX priority ordering.\n");
  console.log("  Option B — Subdomain routing (e.g. comms.village.example.com):");
  console.log("    Only *@comms.village.example.com routes to AgentMail.");
  console.log("    Gmail keeps full control of the apex domain.\n");

  console.log("═══════════════════════════════════════════════════════════════");
  console.log(" DOMAIN STATUS");
  console.log("═══════════════════════════════════════════════════════════════\n");
  console.log(`  Domain   : ${result.domain}`);
  console.log(`  ID       : ${result.domainId}`);
  console.log(`  Status   : ${result.status}`);
  console.log("");
}

main().catch((err) => {
  console.error("Failed:", err);
  process.exit(1);
});
