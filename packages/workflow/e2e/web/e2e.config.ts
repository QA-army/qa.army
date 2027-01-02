// The Web lane: a saved Web Test's plain-language steps in Chromium against the run's target URL
// (the PR preview), each step done or judged by the reference agent (lib/agent.ts, copied from the
// reference e2e/mobile except for its two prompts, which describe a website). The reference worker's E2eDeviceEngine runs this project exactly as it runs
// e2e/mobile: `npx e2e run --target <farm target> ... tests/workspace/plain-language.e2e.ts`, with the
// plan in QAARMY_PLAN_FILE and the output in E2E_OUTPUT. The local Chromium farm
// (src/devices/local-chromium/farm.ts) names the target and sets QAARMY_TARGET_URL.
// Web engine and app.url: https://e2e.com/docs/web . Agents and models: https://e2e.com/docs/agents .
import type { E2EConfig } from 'e2e';
import { surfaceOf, web } from '@e2e-dev/web';
import { qaArmyAgent, qaArmyArbiterAgent, qaArmyFastAgent } from './lib/agent.ts';
import { guardedChromium } from './lib/guarded-chromium.ts';
import { setActiveWebSurface } from './lib/live-frame-capture.ts';
import { qaArmyLiveSubstepReporter } from './lib/live-substeps-reporter.ts';
import { viewportFromJobEnv } from './lib/run-job-viewport.ts';
import { mailedCodeSecret, savedSignInSecret } from './lib/sign-in-scope.ts';

/** The e2e target the local Chromium farm hands the engine (FarmSession.target). */
const WEB_TARGET = 'web-chromium';
const VERCEL_BYPASS_SECRET_RE = /^[A-Za-z0-9]{32}$/;

const rawBypassSecret = process.env.QAARMY_VERCEL_BYPASS_SECRET;
const bypassSecret = rawBypassSecret && VERCEL_BYPASS_SECRET_RE.test(rawBypassSecret) ? rawBypassSecret : undefined;
const rawCdpEndpoint = process.env.QAARMY_CDP_ENDPOINT?.trim();
const cdpEndpoint = rawCdpEndpoint && /^(?:wss?|https?):\/\//.test(rawCdpEndpoint) ? rawCdpEndpoint : undefined;
// Per-step slice mode (`E2eStepRunner`): attach persistently to the host's existing `contexts()[0]`
// via `reconnectEndpoint` so cookies, localStorage, and host-owned continuous recording/debugger streams
// remain unbroken across `e2e -> e2e` and `e2e -> Midscene` steps. `headers` is omitted in persistent
// mode because `@e2e-dev/web` forbids context-creation options alongside `reconnectEndpoint` (the host
// `LocalChromiumSessionManager` already applies preview bypass headers on the persistent context).
const stepSliceMode = process.env.QAARMY_STEP_SLICE === '1' && Boolean(cdpEndpoint);

// A hosted worker sends its local browser through a proxy that lets it reach public addresses only.
const proxyServer = cdpEndpoint ? undefined : process.env.QAARMY_PROXY_SERVER;

const webOptions = {
  ...(proxyServer ? { browser: guardedChromium(proxyServer) } : {}),
  ...(cdpEndpoint
    ? {
        connect: {
          cdpEndpoint: async () => cdpEndpoint,
          ...(stepSliceMode ? { reconnectEndpoint: async () => cdpEndpoint } : {}),
        },
      }
    : {}),
  ...(bypassSecret && !stepSliceMode
    ? {
        headers: {
          'x-vercel-protection-bypass': bypassSecret,
          'x-vercel-set-bypass-cookie': 'samesite',
        },
      }
    : {}),
};

const secrets: Record<string, string | (() => Promise<string>)> = {
  ...(process.env.QAARMY_USER_PASSWORD
    ? {
        'qaarmy-user-password': savedSignInSecret(process.env.QAARMY_USER_PASSWORD),
        ...(process.env.QAARMY_MAIL_SOCKET ? { 'qaarmy-user-otp': mailedCodeSecret } : process.env.QAARMY_USER_OTP ? { 'qaarmy-user-otp': savedSignInSecret(process.env.QAARMY_USER_OTP) } : {}),
      }
    : {}),
  ...(bypassSecret ? { 'qaarmy-vercel-bypass': bypassSecret } : {}),
  ...(cdpEndpoint ? { 'qaarmy-cdp-endpoint': cdpEndpoint } : {}),
};

const rawRunViewport = process.env.QAARMY_VIEWPORT;
const runViewport = viewportFromJobEnv(rawRunViewport);
if (rawRunViewport && !runViewport) {
  throw new Error(`QAARMY_VIEWPORT ${rawRunViewport} is not a RunJob viewport`);
}
const engineOptions = {
  ...webOptions,
  ...(runViewport ? { viewport: runViewport } : {}),
};
const webEngine = web(Object.keys(engineOptions).length > 0 ? engineOptions : undefined);
setActiveWebSurface(() => surfaceOf(webEngine));

export default {
  targets: [
    {
      name: WEB_TARGET,
      engine: webEngine,
      // The model preflight (e2e doctor --check-model) runs before the farm sets a URL; it starts no app.
      // e2e keys its recordings by the app's identity, which defaults to the URL's origin. Every PR
      // preview has its own origin, so without a stable identity no recording ever replays on the next
      // commit and each Run pays for every step again. https://e2e.com/docs/caching
      app: {
        url: process.env.QAARMY_TARGET_URL ?? 'http://127.0.0.1:9',
        ...(process.env.QAARMY_APP_IDENTITY ? { identity: process.env.QAARMY_APP_IDENTITY } : {}),
      },
    },
  ],
  timeout: 300_000,
  output: process.env.E2E_OUTPUT ?? '.e2e',
  workers: 1,
  // The reference agent (Sonnet for complex navigation/explore) and fast Haiku/Flash tier (judge + simple steps).
  agents: {
    default: qaArmyAgent(),
    fast: qaArmyFastAgent(),
    arbiter: qaArmyArbiterAgent(),
  },
  // The leased Test Account's password (and passcode) and any origin-scoped preview bypass secret:
  // declared here so e2e redacts them from reports, traces, console, and observations.
  ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
  // The worker sets QAARMY_VIDEO=on so local Chromium runs keep their replay for the run page.
  // Skip Playwright's recordVideo when connecting to a remote ODR CDP browser (QAARMY_CDP_ENDPOINT):
  // downloading WebM frames over the remote CDP WebSocket during context.close() can hit CLEANUP_TIMEOUT,
  // while the cloud browser provider records its own session video independently.
  ...(!cdpEndpoint && process.env.QAARMY_VIDEO ? { video: process.env.QAARMY_VIDEO as NonNullable<E2EConfig['video']> } : {}),
  // When QAARMY_LIVE_SUBSTEPS=1, stream live `#39` substep payloads over stderr alongside the default list reporter.
  ...(process.env.QAARMY_LIVE_SUBSTEPS === '1' ? { reporters: ['list', qaArmyLiveSubstepReporter()] } : {}),
} satisfies E2EConfig;
