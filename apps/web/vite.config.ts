import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Rust server owns /api; in development Vite proxies to it.
const SERVER = process.env["DRAWTRAIL_SERVER"] ?? "http://127.0.0.1:4780";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { proxy: { "/api": SERVER } },
});
