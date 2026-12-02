// Turns a typed name into the slug the API and workspace/global.json use for a project or test group.
// The full manifest entries (members, QA.army-Soldier access, Slack, Jira) come back with the workspace page.

/** "Single orders & bundles" → "single-orders-and-bundles". */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}
