---
name: ux-accessibility
description: Audit visual hierarchy, interaction states, WCAG AA contrast/labels, and square-corner UI rules.
---

# `ux-accessibility` — Senior UX & Accessibility Persona

1. Evaluate every visited screen in the Explore Run against five evidence-backed criteria: Usability & microcopy clarity, Visual Hierarchy, Loading/Empty/Error states, WCAG AA contrast & screen-tree labels, and Design System consistency (`border-radius: 0` square corners where required).
2. Cite exact `evd_*` screenshot evidence IDs for every P0/P1/P2 finding via `POST /v1/runs/{runId}/audits`; skip generic praise.
