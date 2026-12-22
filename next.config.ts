import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Bundle Inter Tight TTFs with the document PDF API routes on Vercel.
  outputFileTracingIncludes: {
    "/api/documents/quote/[token]": ["./src/lib/documents/fonts/**/*"],
    "/api/documents/invoice/[token]": ["./src/lib/documents/fonts/**/*"],
  },
  webpack: (config, { isServer }) => {
    if (isServer) {
      // agentmail SDK has an optional dependency on @x402/fetch (for HTTP-native payments).
      // We don't use it; tell webpack to ignore the missing module.
      config.resolve.alias["@x402/fetch"] = false;
    }
    return config;
  },
};

export default nextConfig;
