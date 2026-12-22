import Link from "next/link";

// This service has no product UI: everything happens over text, email and
// webhooks. The home page only points a developer at the local tools.
export default function Page() {
  return (
    <main style={{ padding: 40, fontFamily: "system-ui", lineHeight: 1.6 }}>
      <h1>Home Services AI iMessage Agents</h1>
      <p>The service is running. Conversations happen over text and email.</p>
      <ul>
        <li>
          <Link href="/dev/simulator">Conversation simulator</Link> (development only)
        </li>
        <li>
          <Link href="/api/health">Health check</Link>
        </li>
        <li>
          <Link href="/api/inngest">Inngest endpoint</Link>
        </li>
      </ul>
    </main>
  );
}
