// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import type { components } from "./generated/api.js";
export type { components, paths, operations } from "./generated/api.js";
export type Contracts = components["schemas"];
export declare function validateContract<Name extends keyof Contracts>(name: Name, value: unknown): Contracts[Name];
