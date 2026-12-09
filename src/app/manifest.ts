import type { MetadataRoute } from "next";

export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "IM Bigben — Raw Material Plant Inventory Management System",
    short_name: "IM Bigben",
    description: "Raw Material Plant Inventory Management System: receiving, production and issuance.",
    start_url: "/",
    display: "standalone",
    background_color: "#0f3b35",
    theme_color: "#0f3b35",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
