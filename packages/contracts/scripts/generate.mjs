// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { readFile, writeFile, mkdir } from "node:fs/promises";
import openapiTS, { astToString } from "openapi-typescript";

const root = new URL("../", import.meta.url);
const apiUrl = new URL("openapi.json", root);
const api = JSON.parse(await readFile(apiUrl, "utf8"));
const defs = JSON.parse(JSON.stringify(api.components.schemas).replaceAll("#/components/schemas/", "#/$defs/"));
const schema = { $schema: "https://json-schema.org/draft/2020-12/schema", $id: "urn:qa-army:contracts:v1", $defs: defs };
const types = "// SPDX-License-Identifier: MIT\n// Copyright (c) 2026 QA.army\n// Generated from openapi.json.\n\n" + astToString(await openapiTS(apiUrl));
const outputs = new Map([["schema.json", JSON.stringify(schema, null, 2) + "\n"], ["generated/api.d.ts", types]]);
for (const [name, content] of outputs) {
  const dest = new URL(name, root);
  if (process.argv.includes("--check")) {
    if (await readFile(dest, "utf8") !== content) throw new Error("Regenerate " + name);
  } else {
    await mkdir(new URL("./", dest), { recursive: true });
    await writeFile(dest, content);
  }
}
