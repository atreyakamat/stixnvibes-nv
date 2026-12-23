import type { MetadataRoute } from "next";
import { site } from "@/content/site";

// Makes the shop installable from the browser ("Add to Home screen" on
// Android and iPhone): opens full screen with the shop's icon, no APK needed.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: `${site.name} shop`,
    short_name: site.name,
    description: site.description,
    // src=pwa credits visits from the home-screen icon in analytics.
    start_url: "/?src=pwa",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#070707",
    theme_color: "#070707",
    categories: ["shopping", "lifestyle"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Shop", url: "/shop?src=pwa" },
      { name: "My cart", url: "/cart?src=pwa" },
      { name: "Custom stickers", url: "/custom?src=pwa" },
    ],
  };
}
