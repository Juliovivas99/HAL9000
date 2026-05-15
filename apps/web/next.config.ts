import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@hal/events"],
  eslint: {
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
