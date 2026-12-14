import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwind()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { port: 5174, strictPort: true },
  build: {
    // MapLibre (~1 MB, ~280 kB gzipped) is the only chunk above Vite's 500 kB default; it is loaded
    // lazily, only when a map is opened. Keep every eagerly loaded chunk well under this limit.
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            /\/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler)\//.test(id)
          )
            return "react";
          if (/\/node_modules\/(zod|react-hook-form|@hookform)\//.test(id)) return "forms";
          if (/\/node_modules\/maplibre-gl\//.test(id)) return "maplibre";
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    exclude: ["e2e/**", "**/node_modules/**", "**/dist/**"],
    setupFiles: ["./src/test/setup.ts"],
  },
});
