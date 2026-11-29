// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

export default {
  preprocess: vitePreprocess(),
  compilerOptions: { runes: true },
};
