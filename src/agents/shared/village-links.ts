// The Village links every agent may send. Before this existed, no agent knew
// the sign-in page: a paying owner once asked how to log back in
// and was told "I don't have the login page link" three times, because the
// prompts only said never to invent URLs. Keep this list short and true.

import { CLAUDE_CONNECTOR_URL } from "@/lib/constants";
import { IOS_APP_INSTALL_URL } from "@/lib/prospect/draft";

const SITE = "https://village.example.com";

export const VILLAGE_LINKS = {
  site: SITE,
  signIn: `${SITE}/login`,
  signUp: `${SITE}/signup`,
  leadForm: `${SITE}/lead-form`,
  // Claude's own directory listing, which Avery prefers to our /ai-connector
  // explainer page.
  claudeConnector: CLAUDE_CONNECTOR_URL,
  iosApp: IOS_APP_INSTALL_URL,
} as const;

export const VILLAGE_LINKS_PROMPT = `## Village links

Send these exactly when they fit. Never guess or change a Village URL.
- Sign in to an existing account: ${VILLAGE_LINKS.signIn} ("Forgot password?" is on that page if they're locked out)
- New account: ${VILLAGE_LINKS.signUp}
- iPhone app on the App Store: ${VILLAGE_LINKS.iosApp}
- Free website lead form: ${VILLAGE_LINKS.leadForm}
- Use Village inside Claude (opens Village in Claude's connector directory; tap Connect. New owners can set up their business and sign up with their cell right there): ${VILLAGE_LINKS.claudeConnector}
- Village website: ${VILLAGE_LINKS.site}
If someone already has an account and can't get in, send the sign-in link and point them to "Forgot password?" there. You can't look up or reset accounts from a text thread, so never claim to.`;
