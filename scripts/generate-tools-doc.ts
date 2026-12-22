// Generate docs/tools.md from composeTools().
//
// Run: pnpm docs:tools
//
// Stubs required env vars when unset so the registry can be imported without a
// full .env.local. Never used for live DB or channel calls.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

function stubEnv(): void {
  const stubs: Record<string, string> = {
    DATABASE_URL:
      "postgresql://postgres:postgres@127.0.0.1:5432/postgres?pgbouncer=true",
    DIRECT_URL: "postgresql://postgres:postgres@127.0.0.1:5432/postgres",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "stub-anon-key-at-least-20-chars",
    INNGEST_EVENT_KEY: "stub-inngest-event-key",
    INNGEST_SIGNING_KEY: "stub-inngest-signing-key",
    APP_URL: "http://localhost:3000",
    NODE_ENV: "development",
  };
  for (const [key, value] of Object.entries(stubs)) {
    if (!process.env[key]) process.env[key] = value;
  }
}

stubEnv();

const { composeTools } = await import("../src/lib/tools/compose.ts");
const { toolCardKindsLabel } = await import(
  "../src/lib/tools/shared/tool-card-kinds.ts"
);

type ModeSpec = {
  mode: Parameters<typeof composeTools>[0];
  role: Parameters<typeof composeTools>[2];
  heading: string;
  notes?: string;
};

const SPECS: ModeSpec[] = [
  {
    mode: "homeowner_dm",
    role: "homeowner",
    heading: "homeowner_dm",
    notes: "Unattributed intake and attributed 1:1. Group-first product model shrinks this to intake over time.",
  },
  {
    mode: "provider_dm",
    role: "provider",
    heading: "provider_dm (role=provider)",
    notes: "Full registry when prefs are null. ProviderPreferences can disable non-always-on tools.",
  },
  {
    mode: "customer_group",
    role: "provider",
    heading: "customer_group",
    notes: "Provider is present; hold_calendar_slot is deliberately omitted.",
  },
  {
    mode: "team_group",
    role: "provider",
    heading: "team_group",
  },
  {
    mode: "crew_dm",
    role: "crew",
    heading: "crew_dm",
  },
  {
    mode: "parent_dm",
    role: "parent",
    heading: "parent_dm",
    notes: "Read-only, scoped to the linked minor via ctx.scopedToProviderProfileId.",
  },
];

type ToolRow = { name: string; description: string; cardKinds: string };

function toolRows(
  tools: ReturnType<typeof composeTools>,
): ToolRow[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: (tool.description ?? "").replace(/\s+/g, " ").trim(),
    cardKinds: toolCardKindsLabel(tool.name),
  }));
}

function renderTable(rows: ToolRow[]): string {
  const lines = [
    "| Tool | Description | Returns card kind |",
    "|---|---|---|",
    ...rows.map(
      (r) =>
        `| \`${r.name}\` | ${r.description || "(no description)"} | ${r.cardKinds || "text only"} |`,
    ),
  ];
  return lines.join("\n");
}

const generatedAt = new Date().toISOString().slice(0, 10);
const sections: string[] = [];
const summaryRows: string[] = [];

for (const spec of SPECS) {
  const tools = composeTools(spec.mode, null, spec.role);
  const rows = toolRows(tools);
  summaryRows.push(`| \`${spec.heading}\` | ${rows.length} |`);
  sections.push(`## ${spec.heading} (${rows.length})`);
  if (spec.notes) sections.push("");
  if (spec.notes) sections.push(spec.notes);
  sections.push("");
  sections.push(renderTable(rows));
  sections.push("");
}

const body = `# Tool registry

> Auto-generated from \`composeTools()\` in \`src/lib/tools/compose.ts\`.
> Do not edit by hand. Regenerate with \`pnpm docs:tools\`.
>
> Generated: ${generatedAt}

There is no agent \`send_sms\` / \`send_email\` tool. Outbound coordination uses
\`src/lib/delivery/*\` or the outbound queue.

"Returns card kind" is the chat card a tool can attach (card contract v1,
\`src/lib/tools/shared/card-payload.ts\`), from \`TOOL_CARD_KINDS\` in
\`src/lib/tools/shared/tool-card-kinds.ts\`.

## Counts by mode

| Mode | Tools |
|---|---|
${summaryRows.join("\n")}

${sections.join("\n").trim()}
`;

const here = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.join(here, "..", "docs", "tools.md");
await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, `${body}\n`, "utf8");
console.log(`Wrote ${outPath}`);
for (const line of summaryRows) console.log(line);
