# Third-party notices

QA.army's first-party platform code is released under the [AGPL-3.0-only License](../LICENSE) (with MIT-licensed subpackages per [NOTICE](../NOTICE)). The components below keep their own licenses. Running `npm ci` installs the npm packages, and building with Docker Compose puts the npm packages and the other components listed here into the local images. License and NOTICE files ship inside each package under `node_modules/` and inside each upstream image.

| Component | Version | License | Used for |
| :-- | :-- | :-- | :-- |
| e2e, @e2e-dev/core, @e2e-dev/web | 0.26.1 / 0.26.1 / 0.17.2 | Apache-2.0 (NOTICE: Copyright 2026 TesterArmy, Inc.) | Deterministic Web adapter |
| @modelcontextprotocol/server | 2.4.0 | Apache-2.0 | Source-local stdio MCP server |
| Zod | 4.6.7 | MIT | MCP tool input schemas |
| @midscene/web | 1.14.0 | MIT | Optional visual assertion adapter |
| Playwright, playwright-core | 1.65.1 | Apache-2.0 | Browser automation |
| Chromium headless shell (via Playwright) | Playwright 1.65.1 build | BSD-3-Clause and others (Chromium licenses) | Browser in the worker image |
| FFmpeg (via Playwright) | Playwright 1.65.1 build | LGPL-2.1 | Replay encoder in the worker image |
| Temporal TypeScript SDK | 1.24.0 | MIT | Worker and client |
| Temporal server, admin-tools, UI | 1.32.2 / 1.32.2 / 2.56.1 | MIT | Durable execution (`temporalio/*` images) |
| OpenDeviceRouter | `3b5feff` | MIT | Local Chromium and device session leasing |
| tldts, tldts-core | 7.6.10 | MIT (includes the Public Suffix List, MPL-2.0) | Which addresses belong to one registered domain |
| node-postgres (`pg`) | 8.23.1 | MIT | Database client |
| Ajv, ajv-formats | 8.17.1 / 3.0.1 | MIT | Contract validation |
| PostgreSQL | 17.12 | PostgreSQL License | Database (`postgres` image) |
| Node.js | 24.22.3 | MIT and bundled licenses | Runtime (`node` image) |
| nginx | 1.30.0 | BSD-2-Clause | UI server (`nginx` image) |
| Svelte, Vite | see `apps/ui/package.json` | MIT | Web UI build |

To list every installed npm package with its declared license, run:

```bash
npm query '*' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const p of JSON.parse(s))if(p.name)console.log(p.name+'@'+p.version, p.license??'')})"
```
