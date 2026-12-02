// What a Verify judged from, and which steps a review looked at, in the words the run page shows. Pure:
// backend/test/ui-judged-from.test.ts runs it. Its shapes are contracts' (JudgedFrom, LogCheck); the API sends them in
// an assertion's safePayload.judged_from.
import type { JudgedFrom, LogCheck } from "@qa-army-platform/contracts";
import { plural } from "../../platform/global/model.ts";

function logWords(check: LogCheck): string {
  if (!check.held) return `log "${check.match}" expected ${check.expect}, found ${check.found}`;
  // An absent check that held found nothing: what it did is read the window's lines.
  return check.expect === "present" ? `log "${check.match}" present (${plural(check.found, "line")})` : `log "${check.match}" absent (${plural(check.inWindow, "line")} read)`;
}

/** 'Judged from: screenshot · DOM · log "game_ready" present (3 lines)'. */
export function judgedFromText(judged: JudgedFrom): string {
  const withheld = judged.degraded ? ` (screenshot withheld: ${judged.degraded})` : "";
  const parts: string[] = [];
  if (judged.screenshot) parts.push("screenshot", ...(judged.dom ? ["DOM"] : []));
  else if (judged.dom) parts.push(`DOM only${withheld}`);
  else if (withheld) parts.push(`no screenshot${withheld}`);
  if (judged.logs) parts.push(logWords(judged.logs));
  return `Judged from: ${parts.length ? parts.join(" · ") : "nothing recorded"}`;
}
