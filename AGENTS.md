# Agent instructions

- Own each change through acceptance criteria, implementation, review, merge, release, and live verification of the affected journey. Report blockers and keep the work open until the released revision is verified.
- Every pull request requires a genuine passing QA.army check for the exact PR head and its matching candidate artifact, plus all other required CI. A missing, skipped, pending, stale, or failed result blocks merge and release. Never bypass the check or substitute another one for it.
- Add end-to-end coverage for changed journeys. The self-host journey in [README.md](README.md) is the release acceptance test: fresh clone, `npm ci`, `docker compose up -d --build --wait`, first Run, offline receipt verification, restart, and reopening the Run.
- Commit only as `engineering@qa.army` or `coding@qa.army`, and verify both author and committer before pushing.
- Keep secrets, credentials, private links, local workstation paths, and customer data out of files, commits, and PR text.
- Root `package.json` and `package-lock.json` have one writer per change. Use the package manifests under `apps/*` and `packages/*` for dependency changes and reconcile the lockfile with `npm install`.
- Use the [/qa skill](skills/qa/SKILL.md) to write and run Tests against this stack.
