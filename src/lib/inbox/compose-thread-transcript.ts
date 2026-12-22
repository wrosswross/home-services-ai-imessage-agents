export type ThreadMessageForTranscript = {
  direction: "inbound" | "outbound";
  createdAt: Date;
  authorLabel: string;
  bodyText: string;
};

/** Plain-text transcript of a customer email thread for provider forwarding. */
export function composeThreadTranscript(input: {
  customerDisplayName: string;
  subject: string | null;
  messages: ThreadMessageForTranscript[];
}): string {
  const headerLines = [
    `Email thread with ${input.customerDisplayName}`,
    input.subject ? `Subject: ${input.subject}` : null,
    "",
    "──────────────",
  ].filter((line): line is string => line !== null);

  if (input.messages.length === 0) {
    return [...headerLines, "(No messages yet)"].join("\n");
  }

  const body = input.messages
    .map((message) => {
      const stamp = message.createdAt.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
      const from =
        message.direction === "inbound" ? message.authorLabel : "Village";
      const text = message.bodyText.trim() || "(empty message)";
      return `[${stamp}] ${from}:\n${text}`;
    })
    .join("\n\n");

  return [...headerLines, body].join("\n");
}
