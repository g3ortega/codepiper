import { execFileSync } from "node:child_process";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import packageJson from "../../package.json" with { type: "json" };

const WEB_BUILD_ID = process.env.CODEPIPER_WEB_BUILD_ID ?? packageJson.version;

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "codepiper-compress",
      apply: "build",
      writeBundle({ dir }) {
        if (!dir) return;
        execFileSync(
          "bun",
          [
            "--no-install",
            "--no-env-file",
            path.join(import.meta.dirname, "scripts/precompress.ts"),
            path.resolve(dir),
          ],
          { stdio: "inherit" }
        );
      },
    },
  ],
  define: {
    __CODEPIPER_WEB_BUILD_ID__: JSON.stringify(WEB_BUILD_ID),
  },
  // Load .env from monorepo root so VITE_* config is shared with daemon/CLI runtime.
  envDir: path.resolve(import.meta.dirname, "../.."),
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:3456",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://localhost:9999",
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: /node_modules\/(?:react|react-dom|react-router|react-router-dom)\//,
            },
            { name: "chart-vendor", test: /node_modules\/recharts\// },
            { name: "terminal-vendor", test: /node_modules\/@xterm\// },
            { name: "icons", test: /node_modules\/(?:lucide-react|@lucide)\// },
            {
              name: "script-grammar",
              includeDependenciesRecursively: false,
              test: /monaco-editor\/.*\/definitions\/(?:java|type)script\/(?:java|type)script\.js$/,
            },
          ],
        },
      },
    },
  },
});
