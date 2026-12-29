import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { DEFAULT_MEDIA_BASE } from "./src/config";

export default defineConfig({
  plugins: [
    {
      // Warm the media connection and fetch the manifest while the app script downloads (not when ?media= overrides the bucket, as in tests).
      name: "media-hints",
      transformIndexHtml: () => [
        {
          tag: "script",
          injectTo: "head-prepend",
          children: `if(!/[?&]media=/.test(location.search)){for(const [rel,as] of [["preconnect"],["preload","fetch"]]){const l=document.createElement("link");l.rel=rel;l.href=${JSON.stringify(DEFAULT_MEDIA_BASE)}+(as?"/manifest.json":"");l.crossOrigin="anonymous";if(as)l.as=as;document.head.append(l)}}`,
        },
      ],
    },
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
