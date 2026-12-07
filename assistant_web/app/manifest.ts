import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Assistant",
    short_name: "Assistant",
    description: "Every task you own, across Plane and your coding projects.",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#fdbb43",
    icons: [
      { src: "/icon-192.png?v=4", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png?v=4", sizes: "512x512", type: "image/png" },
    ],
  };
}
