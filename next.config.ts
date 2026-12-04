import type { NextConfig } from "next";

// OpenNext packages `.next/standalone`. `output: "standalone"` makes `next build`
// produce that tree, including when CI later runs `opennextjs-cloudflare build --skipNextBuild`.
const nextConfig: NextConfig = {
  poweredByHeader: false,
  output: "standalone",
  // Preview/dev hosts are supplied per environment instead of being committed.
  allowedDevOrigins: process.env.SENTINEL_DEV_ORIGINS?.split(",").map((origin) => origin.trim()).filter(Boolean),
};
export default nextConfig;