import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  async redirects() {
    return [
      { source: "/design", destination: "/", permanent: true },
      { source: "/design/models/:path*", destination: "/models/:path*", permanent: true },
    ];
  },
};

export default config;
