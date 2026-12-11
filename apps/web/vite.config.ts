import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

export default defineConfig({
  plugins: [react()],
  // Relative asset paths, so the build works from any folder and inside the server binary.
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(version) },
});
