import type { NextConfig } from "next";

// The app is exported as static files and served by Firebase Hosting (Spark plan:
// no server code). All data access happens in the browser through the Firebase SDK.
const nextConfig: NextConfig = {
  output: "export",
  // Emit /route/index.html so Firebase Hosting serves every route without rewrites.
  trailingSlash: true,
  images: { unoptimized: true },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
