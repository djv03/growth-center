import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // native module: load from node_modules at runtime instead of bundling
  serverExternalPackages: ["better-sqlite3", "exceljs"],
};

export default nextConfig;
