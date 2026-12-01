// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const schema = JSON.parse(readFileSync(new URL("./schema.json", import.meta.url), "utf8"));
const ajv = new Ajv2020({ allErrors: true });
addFormats(ajv);
ajv.addSchema(schema);
const validators = new Map();

export function validateContract(name, value) {
  if (!Object.hasOwn(schema.$defs, name)) throw new TypeError("Unknown QA.army contract: " + name);
  if (!validators.has(name)) validators.set(name, ajv.compile({ $ref: schema.$id + "#/$defs/" + name }));
  const validate = validators.get(name);
  if (!validate(value)) throw new TypeError(name + ": " + ajv.errorsText(validate.errors));
  return value;
}
