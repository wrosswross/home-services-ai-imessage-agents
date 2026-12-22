import * as stytch from "stytch";
import { getStytchDomain, getStytchProjectId, getStytchSecret } from "@/records/lib/mcp/env";

declare global {
   
  var stytchClientGlobal: stytch.Client | undefined;
}

export function getStytchClient(): stytch.Client {
  if (!globalThis.stytchClientGlobal) {
    globalThis.stytchClientGlobal = new stytch.Client({
      project_id: getStytchProjectId(),
      secret: getStytchSecret(),
      custom_base_url: getStytchDomain(),
    });
  }
  return globalThis.stytchClientGlobal;
}
