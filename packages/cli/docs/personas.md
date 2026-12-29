# Personas and ICP

`qa-army` does not identify an app's ICP or Personas.

## What the CLI can read

`qa screen-graph journeys <id>` lists journeys already stored on a screen graph. Each journey is `id`, `name`, `edge_ids`, and `to_screen_id`. The command expands `edge_ids` into a step path (`action`, routes, semantic target). It does not invent a persona, a segment, or a critical-journey catalog.

`screen-graph crawl` sends `app_id`, `start_url`, `platform`, `max_depth`, and `page_budget`. It has no `--persona` flag.

## Gap

Platform pull requests #536, #537, and #538 and the platform default branch do not expose a REST endpoint that identifies ICP or Personas for an app.

- #536 adds execution platforms. It has no persona route.
- #537 exposes CopilotKit chat actions such as `list_personas` and `list_critical_journeys` (slots 1, 2, 3, 5, 10, 15, and 25). Those actions list saved records over a chat stream. They are not `GET /v1/personas` or `GET /v1/icp`. Screen-graph actions in that contract are stubs. This CLI does not wrap the chat stream.
- #538 documents a draft persona and journey catalog and lets a screen-graph create call carry an existing `persona_id`. The catalog is product source, not an identification API. Wire ids are `per_` plus 32 lowercase hex, not human catalog keys.
- The default branch has `POST /v1/projects/{id}/posthog/persona-scout`, which matches saved Personas to PostHog anomalies. It is not an ICP identification API, it rejects agent credentials, and it depends on a PostHog connection. This CLI does not call it.

Until a canonical `GET` or `POST` identification route exists, `qa personas` and `qa icp` stay unimplemented. A command that guessed personas from a screen graph would fabricate a capability.

## Wording

Use the word Personas. Persona records use `persona_id`, `name`, and `posture`.
