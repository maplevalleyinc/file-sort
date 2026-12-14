import path from "path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
export default defineConfig({
  root: path.resolve(import.meta.dirname, "renderer"),
  base: "/ui/",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "renderer/src") } },
  build: { outDir: "dist", emptyOutDir: true, target: "esnext", chunkSizeWarningLimit: 4000 },
  worker: { format: "es" },
});
