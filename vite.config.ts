import { defineConfig } from "vite";

export default defineConfig({
  base: "./", // works on GitHub Pages under /bm-library/ and on any other host
  build: {
    target: "es2023",
    rollupOptions: { input: { main: "index.html", mapping: "mapping.html", librarian: "librarian.html" } },
  },
  worker: { format: "es" },
});
