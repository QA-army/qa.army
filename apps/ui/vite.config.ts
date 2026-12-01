// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { defineConfig, loadEnv } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

// The browser always calls the same-origin /v1 API. In development and `vite preview`
// that path is proxied to the local API service (port 4400 by default).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "QA_ARMY_");
  const api = env.QA_ARMY_API_URL || "http://127.0.0.1:4400";
  const proxy = { "/v1": { target: api, changeOrigin: false } };
  return {
    plugins: [svelte()],
    base: "/",
    server: { host: "127.0.0.1", port: 5173, strictPort: false, proxy },
    preview: { host: "127.0.0.1", port: 4173, strictPort: false, proxy },
    build: { target: "es2022", sourcemap: true },
  };
});
