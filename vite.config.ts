import { defineConfig } from "vite";
import { fileURLToPath, URL } from "node:url";

// Vite 設定: Cloudflare Pages への静的ビルド出力
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    outDir: "dist",
    target: "es2022",
    rollupOptions: {
      // 診断画面 (index.html) と管理画面 (admin.html → /admin) の 2 ページ
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        admin: fileURLToPath(new URL("./admin.html", import.meta.url)),
      },
    },
  },
});
