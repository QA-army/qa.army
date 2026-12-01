// What a Verify judged from, in the words the Run page shows.
import { plural, type JudgedFrom, type LogCheck } from "./substep-evidence";

function logWords(check: LogCheck): string {
  if (!check.held) return `log "${check.match}" expected ${check.expect}, found ${check.found}`;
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
