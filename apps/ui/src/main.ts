// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";

const target = document.getElementById("app");
if (!target) throw new Error("Missing #app mount point.");

// Synthetic previews exist only in `--mode synthetic` builds. Vite replaces MODE at build
// time, so a production build contains no fixture code and always calls the real API.
const synthetic = import.meta.env.MODE === "synthetic";
if (synthetic) {
  const { installSyntheticApi } = await import("./synthetic/install");
  await installSyntheticApi();
}

mount(App, { target, props: { synthetic } });
