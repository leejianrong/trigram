import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    VitePWA({
      registerType: "autoUpdate",
      manifest: {
        name: "Trigram",
        short_name: "Trigram",
        description: "A social feed for 3D assets and explorable worlds",
        theme_color: "#0b0b10",
        background_color: "#0b0b10",
        display: "standalone",
        icons: [{ src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
      },
      // 3D media is large and cached deliberately later; precache only the app shell.
      workbox: { globPatterns: ["**/*.{js,css,html,svg}"], maximumFileSizeToCacheInBytes: 5_000_000 },
    }),
  ],
  build: { target: "es2022" },
});
