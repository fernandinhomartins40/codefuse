import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const raiz = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: raiz,
  base: "./", // relativo: o mesmo build serve na raiz (app) e em /projetos/ (super painel)
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { outDir: fileURLToPath(new URL("./dist", import.meta.url)), emptyOutDir: true },
});
