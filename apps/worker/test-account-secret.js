// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

// Use a read-only secret-manager export on the worker. No path or executable
// from a Test, a model, or an account record can select the secret source.
export async function resolveLocalCredentials(store, account) {
  const directory = process.env.QA_ARMY_TEST_ACCOUNT_SECRETS_DIR;
  if (!directory || !isAbsolute(directory) || !/^tac_[0-9a-f]{32}$/.test(account.id)) {
    throw new Error("Local Test Account secret store is unavailable.");
  }
  const { rows } = await store.query(
    "SELECT revoked FROM qa_test_accounts WHERE workspace_id=$1 AND (project_id IS NULL OR project_id=$2) AND id=$3",
    [account.workspaceId, account.projectId ?? null, account.id]);
  if (rows.length !== 1 || rows[0].revoked) throw new Error("Test Account is unavailable.");
  let file;
  try {
    file = await open(join(directory, account.id + ".json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || (process.platform !== "win32" && (info.mode & 0o077)) || info.size > 16384) throw new Error();
    const value = JSON.parse(await file.readFile("utf8"));
    const scopeMatches = account.projectId ? value.projectId === account.projectId : (value.projectId === undefined || value.projectId === null);
    if (value.workspaceId !== account.workspaceId || !scopeMatches ||
        value.loginOrigin !== new URL(account.loginUrl).origin ||
        !account.allowedOrigins.includes(value.loginOrigin) ||
        typeof value.username !== "string" || !value.username || value.username.length > 320 ||
        typeof value.password !== "string" || !value.password || value.password.length > 1024 ||
        /[\u0000\r\n]/.test(value.username + value.password)) throw new Error();
    return { username: value.username, password: value.password, approvedObservation: value.approvedObservation };
  } catch {
    throw new Error("Test Account secret is unavailable or does not match its scope.");
  } finally {
    await file?.close();
  }
}
