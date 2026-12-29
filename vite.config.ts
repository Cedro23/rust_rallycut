import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/target/**", "**/src-tauri/**"] },
    // Only used when the interface runs in a browser (see README).
    proxy: { "/api": "http://127.0.0.1:1421", "/media": "http://127.0.0.1:1421" },
  },
});
