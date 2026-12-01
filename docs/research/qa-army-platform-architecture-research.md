# **Architectural Boundaries and Platform Blueprint for QA.army**

Building **QA.army** on **Temporal** for durable orchestration and **e2e** (e2e-inc/e2e) as the default execution adapter is a structurally sound foundation for modern greenfield web, mobile, Electron, and macOS testing workloads1. Yet e2e is not a universal superset of UI automation. Its foundational invariants—an owned-driver runtime built on Playwright and agent-device, an accessibility-tree-first perception and replay-cache engine, strict secret redaction, and a greenfield Node.js/TypeScript runner—structurally preclude specific classes of automation that **Midscene.js**, **Appium**, and **Alumnium** are built around1. Adopting those capabilities inside e2e would require inverting its core architecture rather than shipping incremental features.  
To design QA.army's adapter fleet without over-engineering around temporary late-2026 feature gaps, you must separate **permanent structural exclusions** from **transient roadmap gaps** (such as Windows/Linux accessible desktop apps or HarmonyOS and Smart TVs, which e2e's existing OS accessibility and agent-device foundations can plausibly absorb)1. The nine pickable capabilities detailed below represent durable architectural moats across Midscene.js (live Chrome extension session bridging, pure-pixel zero-accessibility automation over RDP/canvas/custom interfaces, and three-role specialized VLM routing), Appium (W3C WebDriver/BiDi server transport for universal cloud device farms, modular in-process Espresso and non-standard drivers like Unity, and server-side cross-cutting plugins), and Alumnium (zero-migration brownfield wrapping of legacy Selenium/Appium/Maestro drivers, native polyglot Python/Java/TypeScript in-process harnesses, and driver-agnostic compressed-tree sub-agents)4.  
One licensing boundary requires an immediate architectural decision before writing integration code: **Plane**'s Community Edition is licensed under **AGPL-3.0**, whereas e2e and Appium are **Apache-2.0** and Midscene.js and Alumnium are **MIT**5. QA.army should integrate Plane strictly as an external decoupled service over its 180+ REST API endpoints, webhooks, and MCP server rather than embedding Plane source code, keeping QA.army's Svelte UI, Temporal workflows, and adapter layer license-clean14.

## **Structural Anatomy: What Each Framework Can Never Offer**

Every UI automation framework locks in an irreversible architectural bet at its foundation: who owns the browser or device lifecycle, how the agent perceives the screen, and what protocol separates test logic from the execution target. Once committed, those bets determine not only where the framework excels, but also which capabilities it structurally cannot offer without breaking its own design guarantees.  
_(diagram omitted from the public copy)_

### **What e2e Structurally and Architecturally Never Offers**

e2e is engineered as a security-hardened, CI-gating replacement framework that blends deterministic Playwright and native locators with bounded agentic steps1. Its web engine drives Chromium, Firefox, and WebKit through Playwright; its mobile engine drives iOS simulators, Android emulators, and connected physical phones via the agent-device background daemon; and its experimental desktop and Electron packages rely on an in-process Rust macOS accessibility driver (crates/e2e-desktop-napi) and Chromium's accessibility tree, respectively1. Every upstream layer assumes a **redacted semantic accessibility tree**: e2e strips raw HTML, cookies, headers, and environment values, masks password fields, replaces registered secrets with \[SECRET\], and transmits only incremental semantic diffs between actions2. Even its @e2e-dev/decision executor formulates UI control as a bounded multiple-choice problem (capped at 255 options per turn) over the semantic tree, paired with a separate small text model that never receives screenshots2.  
Because those invariants govern its runner, caching format, and security guarantees, e2e structurally cannot offer four classes of capability without contradicting its own design. First, it cannot provide **zero-migration wrapping of pre-existing Selenium, Appium, or Maestro driver instances across polyglot stacks**: e2e owns the browser/device lifecycle, runner, and fixture graph inside Node.js/TypeScript, and its official migration guides position it as a destination *away* from Selenium, Appium, Playwright, Cypress, Detox, and Maestro1. Independent ports such as e2e-dotnet re-implement portions of the SDK in another language rather than decorating live legacy drivers17.  
Second, e2e cannot deliver **cacheable, first-class pure-pixel automation over opaque or non-accessible surfaces**. While e2e does offer opt-in vision: true, vision: 'only', and decision-model coordinate fallbacks (tap\_at, which consumes 4 decision calls plus 1 text call across zoomed crops, and type\_at, which consumes 2 decision calls plus 1 text call and cannot clear existing text in drawn fields), its replay cache degrades whenever the semantic tree is absent2. Under e2e's cache specification, any interaction touching a control without a usable semantic description is marked truncated and never replays; steps interacting with cross-origin iframes or producing no semantic control/route diff are marked no-change and execute live on every run; and agent.assert, agent.waitFor, and agent.extract never replay from cache at all19.  
Third, e2e does not act as a **W3C WebDriver or WebDriver BiDi protocol server**, nor does it host in-process native instrumentation like Android Espresso or cross-cutting server-side middleware plugins4. Cloud device testing in e2e relies on dedicated vendor integration packages (@e2e-dev/browserstack, @e2e-dev/testmu, @e2e-dev/limrun, @e2e-dev/eas) or hosting an agent-device daemon alongside remote devices1. Fourth, e2e's isolated Playwright contexts and strict secret-hygiene model ("no raw HTML, cookies, headers") directly rule out **hijacking a live human Chrome profile via browser extension** to reuse active user cookies, corporate SSO extensions, and open desktop tabs2.

### **What Midscene.js Structurally and Architecturally Never Offers**

Midscene.js makes the inverse architectural bet: it is an MIT-licensed, **pure vision-driven GUI agent** that inspects rendered screenshots to run a three-step Plan \-\> Locate & Act \-\> Verify cycle without depending on DOM trees or accessibility semantics5. That pixel-first design allows one unified Agent API to span Playwright, Puppeteer, Chrome Bridge, Android (ADB/scrcpy/YADB), iOS (WebDriverAgent with native MJPEG streaming), HarmonyOS (HDC), native desktop/RDP (libnut-core plus Xvfb on headless Linux), and arbitrary custom surfaces through AbstractInterface5.  
The same pure-vision commitment permanently excludes four capabilities. First, Midscene cannot run in a **text-only LLM mode or enforce semantic accessibility compliance**—its model configuration guide explicitly notes that non-visual models such as DeepSeek-V4-Pro cannot be used, and bypassing the accessibility tree means tests never catch broken ARIA roles or unlabeled controls as a side effect of execution5. Second, sending raw screenshots directly to VLMs prevents **structural zero-pixel secret redaction** prior to model inference—whereas e2e defaults to text snapshots with \[SECRET\] redaction and masks secure fields on screenshots after secret fills2. Third, pure visual grounding is structurally **blind to off-screen or non-visual DOM state**; elements below the fold or hidden attributes require scrolling or custom TypeScript Business Nodes to inspect, whereas accessibility-tree engines read full document structure immediately5. Fourth, Midscene drives mobile platforms over direct ADB, WDA, and HDC transports rather than serving **W3C WebDriver protocol sessions** for managed enterprise device clouds5.

### **What Appium Structurally and Architecturally Never Offers**

Appium—an Apache-2.0 project maintained by the OpenJS Foundation with over 17,000 GitHub stars—is the canonical **W3C WebDriver protocol orchestration server**13. Its modular Appium 2.x/4.x architecture separates a thin HTTP routing server from independently versioned platform **Drivers** (UiAutomator2, XCUITest, Espresso, Safari, Gecko, Windows, Mac2, plus community drivers such as Unity scene automation) and cross-cutting **Plugins** (images, execute-driver), speaking natively to client libraries in Java, Python, Ruby, JavaScript, C\#, and PHP4.  
Because Appium is intentionally a deterministic transport and driver-mapping bus, it structurally never offers **native agentic reasoning, VLM grounding, or self-healing action caches**13. External MCP layers like appium-mcp can attach an opt-in appium\_ai vision lookup tool on top of an Appium session, but Appium itself remains a selector-driven command translator13. Equally permanent is Appium's **client-server HTTP round-trip boundary** (Client \-\> Server \-\> Driver \-\> Native Engine \-\> Device), which imposes higher per-command latency than in-process Playwright/CDP or local native daemons—even when mitigated by the execute-driver batching plugin or Android's in-process Espresso driver10. Finally, Appium deliberately omits a built-in test runner, suite lifecycle engine, or interactive visual replay reporter, delegating those layers to external client frameworks such as WebdriverIO, TestNG, or Pytest10.

### **What Alumnium Structurally and Architecturally Never Offers**

Alumnium adopts a minimalist wrapper philosophy: rather than owning browsers, mobile daemons, or test runners, it is an MIT-licensed **AI test harness and MCP server** (Alumni(driver)) that wraps an existing Playwright, Selenium, Appium, Maestro, or Xcode driver instance6. It compresses the wrapped driver's accessibility tree for fast, low-tier LLMs across Python, TypeScript, and Java (ai.alumnium:alumnium:0.24.0) SDKs—backed by an Alumnium client-server layer—and caches resolved elements so subsequent runs execute at native driver speed6.  
That non-invasive architecture permanently prevents Alumnium from offering **owned browser/device runtimes or cloud device orchestration**; it inherits every capability, flakiness pattern, and lifecycle limitation of whichever driver the user supplies6. Because it depends exclusively on the host driver's compressed accessibility tree to keep LLM spend low, it structurally struggles on **non-accessible visual surfaces** (\<canvas\>, WebGL, custom-drawn widgets) and remains exposed to accessibility-tree anomalies such as off-screen or CSS-transformed (transform: translateX(100%)) closed drawers that remain exposed in DOM snapshots and trap agents in retry loops25. Nor does Alumnium attempt to offer probability-gated decision models (minProbability/minConfidence) or full scrubbable visual-replay suites2.

## **Capability Pick-List: What Midscene, Appium, and Alumnium Offer That e2e Structurally Cannot**

QA.army should only register a specialist adapter when a workload hits an architectural ceiling that e2e cannot cross without abandoning its own design. The scorecard below isolates the **nine permanent capabilities** worth cherry-picking across Midscene.js, Appium, and Alumnium, and contrasts them directly against **two transient roadmap gaps** you should not build permanent architectural workarounds around.  
_(diagram omitted from the public copy)_

### **Capabilities to Pick from Midscene.js**

Midscene.js delivers three permanent capabilities anchored in its pure-pixel perception loop and Chrome extension bridge, alongside one strong authoring pattern worth borrowing across QA.army.

| Capability | Architectural Mechanism in Midscene.js | Why e2e Structurally Cannot Offer It | QA.army Use Case |
| :---- | :---- | :---- | :---- |
| **1\. Live Chrome Session Bridge (AgentOverChromeBridge)** | Node.js Bridge Server (ws://localhost:3766 or private LAN) connects to the Midscene Chrome Extension to bind connectCurrentTab() inside a user's active Chrome browser9. | Contradicts e2e's isolated Playwright CI contexts and strict secret hygiene (no raw cookies, headers, or live user profiles exposed)2. | Testing enterprise SaaS gated by hardware SSO/MFA, corporate VPN extensions, or interactive human-assisted debugging. |
| **2\. Pure-Pixel AbstractInterface & Opaque/RDP Desktop Control** | Drives any surface supplying only screenshotBase64(), logical size(), and Zod actionSpace()—covering remote Windows RDP, Qt/WPF/cross-app desktop, \<canvas\>, and cross-origin iframes5. | e2e's cache marks unlabeled controls truncated and cross-origin iframes no-change (never cached); type\_at cannot clear drawn fields; @e2e-dev/desktop depends on OS accessibility trees1. | Legacy ERP/RDP desktops, financial \<canvas\> charts, WebGL, embedded payment iframes, and cross-application workflows (e.g., browser to Excel to Slack)5. |
| **3\. Decoupled Three-Role Specialized VLM Routing** | Independently assigns dedicated multimodal models to **Planning** (branching), **Locate** (coordinate grounding such as UI-TARS, AutoGLM, or Jev), and **Insight** (visual assertions/extraction)5. | e2e executes either a single tool-calling LLM loop over text snapshots or its @e2e-dev/decision choice model paired with a screenshot-blind text model2. | Dense, custom-rendered visual UIs where specialized grounding VLMs improve click accuracy and cost efficiency5. |

Two evidence caveats apply when evaluating Midscene.js workloads. First, Midscene's vendor-published benchmarks report 96.7% Pass@1 (58 of 60 tasks) on AppControlBench at \$0.59 total model cost using Doubao Seed 2.1 Turbo, 93.1% Pass@1 (97.4% Pass@3) on AndroidWorld using Gemini-3.5-Flash, and 78.6% Pass@1 (92 of 117 tasks) on MobileWorld using Gemini-3.6-Flash5. No independent head-to-head benchmark comparing Midscene.js, e2e, and Alumnium on identical test suites was found, so treat those figures as vendor baselines rather than guaranteed cross-framework deltas. Second, Midscene Test's **declarative YAML \+ Zod-typed Business Nodes (midscene-node-spec.md)** pattern5 is not permanently impossible for e2e to replicate and therefore does not belong on the permanent-exclusion list—yet adopting that auto-generated Node Spec contract inside QA.army's Svelte/Plane authoring layer lets both human QA engineers and coding agents compose steps cleanly across *all* adapters.

### **Capabilities to Pick from Appium**

Appium contributes three permanent protocol- and driver-layer capabilities that e2e's bespoke agent-device daemon architecture will not replicate.

| Capability | Architectural Mechanism in Appium | Why e2e Structurally Cannot Offer It | QA.army Use Case |
| :---- | :---- | :---- | :---- |
| **4\. W3C WebDriver & BiDi Protocol Server for Universal Device Clouds** | Standardized HTTP and WebDriver BiDi server protocol with vendor-namespaced W3C capabilities accepted natively by Sauce Labs (WebDriver BiDi & Real Device Access), BrowserStack, LambdaTest, AWS Device Farm managed endpoints, and TestMu AI (which reports 50,000+ real and virtual devices in its own blog)4. | e2e drives mobile targets via agent-device and per-vendor packages (@e2e-dev/\*); adopting W3C WebDriver as its core transport would surrender its low-latency daemon architecture1. | Regulated enterprises mandated to execute against pre-contracted AWS Device Farm, Sauce Labs, or on-premise W3C device grids. |
| **5\. In-Process Espresso & Open Modular Driver Registry** | Appium 2.x/4.x loads independent drivers—including Android Espresso for fast in-process grey-box testing, UiAutomator2, XCUITest, Windows, Mac2, and community drivers like Unity scene automation4. | e2e is strictly black-box and tightly couples its runner to opinionated @e2e-dev/\* engines; it offers neither in-process Android instrumentation nor an open W3C driver registry1. | Synchronized Android suites needing Espresso speed/internals, Unity game scenes, and native Windows apps via Appium's Windows driver. |
| **6\. Cross-Cutting Server-Side Protocol Plugins & Proxy Mode** | appium plugin install injects middleware (execute-driver command batching, images visual matching, custom waits, performance profiling) across *all* drivers at the protocol boundary4. | e2e invokes SDK engines in-process without an intermediary protocol proxy where cross-driver middleware can intercept serialized commands1. | Org-wide latency optimization (execute-driver), custom compliance audit logging, or unified device profiling across heterogeneous drivers. |

Two operational nuances prevent surprises during Appium integration. First, cloud farm endpoints vary in protocol coverage: a TestMu AI competitive analysis notes that AWS Device Farm's managed Appium endpoint currently restricts execution to UiAutomator2 and XCUITest without Appium plugins or WebDriver BiDi, whereas Sauce Labs exposes WebDriver BiDi alongside Appium38. QA.army's Appium adapter should therefore treat plugins and BiDi as capability-negotiated options per grid. Second, on physical iOS handsets, *both* Appium's XCUITest driver (via WebDriverAgent) and e2e's agent-device (via its custom XCTest runner) require Xcode code signing2. Appium's durable physical-device advantage lies in **universal W3C cloud-farm delegation** (offloading WDA signing across managed real-device pools), **broader physical-device OS controls** (whereas e2e's agent-device explicitly fails simulator-only controls such as permissions, biometrics, keychain, clipboard, and location on physical phones2), and **polyglot W3C client interoperability**13.

### **Capabilities to Pick from Alumnium**

Alumnium addresses the single largest adoption barrier for an open-source QA platform: **brownfield enterprises with thousands of existing Selenium, Appium, or Maestro tests written in Java or Python**.

| Capability | Architectural Mechanism in Alumnium | Why e2e Structurally Cannot Offer It | QA.army Use Case |
| :---- | :---- | :---- | :---- |
| **7\. Zero-Migration Brownfield Driver Wrapping** | Alumni(driver) wraps a live, user-owned Selenium, Appium, Playwright, Maestro, or Xcode driver instance in place without replacing page objects, fixtures, or grids6. | e2e is a greenfield replacement framework (docs/migrate/\*) that insists on owning browser/device sessions and test lifecycles1. | Onboarding enterprise teams into QA.army on Day 1 by augmenting brittle steps inside legacy Selenium/Appium/Maestro repos instead of forcing a rewrite. |
| **8\. Native Polyglot In-Process AI Harness SDKs (Python, Java, TS)** | Official Python (pip), Java (ai.alumnium:alumnium:0.24.0), and TypeScript SDKs exposing do/act, check, and get over an Alumnium client-server layer6. | e2e's runner, fixtures, decision executors, and replay cache are structurally bound to Node.js/TypeScript1. | Embedding AI-assisted steps directly inside legacy Java TestNG/JUnit or Python Pytest Temporal workers. |
| **9\. Driver-Agnostic Compressed-Tree MCP Sub-Agent** | Pairs sparse high-level planning (such as Claude Code reading Markdown specs) with cheap, low-tier LLM execution over a compressed accessibility tree on *any* wrapped driver33. | Although e2e ships npx e2e mcp and fast decision models, its MCP server only drives e2e's own engines—not legacy Selenium, Appium, or Maestro sessions1. | Low-cost exploratory or Markdown-authored runs over legacy corporate Selenium/Appium fleets. |

As with Midscene.js, treat Alumnium's cost numbers with appropriate calibration: in a TestGuild interview, Alumnium's creator reported per-test costs under \$0.01 and roughly \$5 across 610 real-world tasks using Claude Code paired with Alumnium's MCP sub-agent34. No independent third-party benchmark verifying those figures against e2e's decision-model or cache modes exists in the available evidence.

### **Distinguishing Transient e2e Roadmap Gaps from Permanent Ceilings**

Avoid building permanent QA.army workarounds around two late-2026 e2e gaps that are **roadmap milestones rather than structural ceilings**. First, while @e2e-dev/desktop is currently an experimental macOS-only Rust accessibility driver (crates/e2e-desktop-napi), Windows (UI Automation / UIA) and Linux (AT-SPI) expose native OS accessibility trees conceptually equivalent to macOS AX1. e2e can ship Windows and Linux accessible desktop crates without changing its architecture—so reserve Midscene for **non-accessible, custom-rendered, cross-app, or remote RDP desktop** workloads rather than accessible Windows apps in general. Second, although Midscene already packages @midscene/harmony over HDC while e2e currently ships web, iOS/Android mobile, macOS desktop, and Electron, e2e's underlying agent-device runtime *already* lists HarmonyOS, tvOS, Android TV, Fire TV, Vega OS, and Linux1. Exposing those targets inside e2e is a packaging step, not an architectural impossibility.

## **High-Level Platform Architecture for QA.army**

Combining **Svelte**, **Plane**, **ReportPortal**, **Temporal**, and a **four-adapter worker fleet** (e2e default plus Midscene, Appium, and Alumnium specialists) cleanly separates four concerns: **Plane** owns human-facing test governance and defect traceability, **ReportPortal** owns statistical failure triage and flake clustering, **Temporal** owns distributed durability, priority routing, and human-in-the-loop pauses, and the **Adapter Fleet** remains stateless and swappable15.  
\+--------------------------------------------------------------------------+  
\| TIER 1: INTERFACE & TRIGGERS \|  
\| \[ Svelte Web UI \] \[ GitHub PR & CI Triggers \] \[ QA.army CLI & MCP \] \|  
\+------------------------------------+-------------------------------------+  
\| HTTPS / Webhooks / gRPC  
v  
\+--------------------------------------------------------------------------+  
\| TIER 2: CONTROL PLANE & GOVERNANCE \|  
\| \[ Plane Test Mgmt \] \<--REST/Hooks--\> \[ QA.army API Gateway \] \|  
\| (AGPL Sidecar) \| ^ \|  
\| \| \| ML Triage \|  
\| \| \| & Analytics \|  
\| \[ ReportPortal ML Triage \] \<-----------------+-----------+-------+ \|  
\+----------------------------------------------+-------------------+-------+  
\| Start / Signal / ^  
\| Update / Query \|  
v \|  
\+------------------------------------------------------------------+-------+  
\| TIER 3: TEMPORAL DURABLE EXECUTION ENGINE \| \|  
\| \* Parent & Child Workflows \* Task Queues & Priority \| \|  
\| \* Activity Heartbeats \* Human-in-the-Loop Signals \| \|  
\+---+-------------------+-------------------+------------------+---+ \|  
\| tq-e2e-\* \| tq-midscene-\* \| tq-appium-\* \| tq-alum-\* \|  
v v v v \|  
\+------------------------------------------------------------------+-------+  
\| TIER 4: PLUGGABLE ADAPTER WORKER FLEETS \| \|  
\| \[ e2e Default \] \[ Midscene \] \[ Appium \] \[ Alumnium \] \| \|  
\| Playwright, Vision, RDP, W3C WebDriver, Legacy Driver \| \|  
\| agent-device, Chrome Bridge Espresso, Grid Wrap (Py/Jv/TS) \| \|  
\| Decision Model \| \|  
\+---+-------------------+-------------------+------------------+---+ \|  
\| \| \| \| \|  
v v v v \|  
\+------------------------------------------------------------------+-------+  
\| TIER 5: EXECUTION TARGETS & ARTIFACT STORAGE \| \|  
\| \[ Web & Electron \] \[ iOS/Android/HarmonyOS \] \[ Desktop & RDP \] \| \|  
\| \[ Cloud Device Farms (AWS/Sauce/BrowserStack) \] \| \|  
\| \[ S3 / MinIO Evidence & Cache Store \] \---------------------------+-------+  
\+--------------------------------------------------------------------------+  
Each horizontal tier enforces strict isolation so that UI responsiveness, license boundaries, durable orchestration, and volatile browser/device infrastructure never entangle one another14:

| Architectural Tier | Core Components | Protocol & Responsibility Boundary |
| :---- | :---- | :---- |
| **Tier 1: Interface & Triggers** | Svelte Web UI, GitHub PR & CI Triggers, QA.army CLI & MCP48 | Thin clients and event ingress only; never execute tests or hold durable run state in web endpoints47. |
| **Tier 2: Control Plane & Governance** | QA.army API Gateway, Plane Test Management (AGPL sidecar), ReportPortal ML Triage14 | Plane manages Workspaces, Modules (suites), Work Items (cases/bugs), and Cycles via REST/Webhooks/MCP; ReportPortal ingests launches for ML Auto-Analysis failure clustering; Gateway translates actions into Temporal Client calls. |
| **Tier 3: Durable Orchestration Spine** | Temporal Server / Cloud (Parent & Child Workflows, Task Queues & Priority, Heartbeats, Signals/Updates)3 | Persists deterministic workflow state across crashes, schedules retries, enforces tenant/urgency fairness, and pauses durably at zero compute cost for human approvals. |
| **Tier 4: Pluggable Adapter Worker Fleets** | e2e Default Worker Fleet plus Midscene, Appium, and Alumnium Specialist Worker Fleets1 | Stateless processes polling dedicated named Task Queues; wrap each framework behind a uniform QAAdapter contract inside Temporal Activities44. |
| **Tier 5: Targets & Artifact Storage** | Web/Electron, iOS/Android/HarmonyOS, Desktop/RDP, W3C Cloud Device Farms, S3/MinIO Evidence & Cache Store1 | Executes tests against real or virtual environments; streams videos, traces, screenshots, and cache snapshots directly to object storage while returning only compact URL references to Temporal, ReportPortal, and Plane53. |

### **How Temporal Primitives Solve Agentic QA Failure Modes**

Conventional CI runners break down once agentic tests enter production: an out-of-memory worker kills a long-running regression suite, a dropped cloud device connection wastes accumulated LLM spend, or a stale cache requires a QA engineer to review and approve self-healing hours later. Temporal's durable execution primitives map directly onto those failure modes3.  
_(diagram omitted from the public copy)_  
Implementing this Temporal orchestration spine reliably in production requires five non-negotiable engineering contracts44:

> 1. **Keep Event History Lightweight and Encrypted**: Never pass raw base64 screenshots, DOM trees, videos, or .e2e/cache/ payloads through Workflow or Activity return values53. Upload all artifacts directly from the Worker Activity to S3/MinIO and pass only signed object keys and compact metadata through Event History. Apply a Temporal **Payload Codec** to encrypt history payloads, and inject test secrets inside Worker environment/secret stores rather than passing plaintext credentials as Workflow arguments47.  
> 2. **Bound History via Child Workflows and Continue-As-New**: A single Workflow looping over large suites accumulates excessive Event History even when every step succeeds53. Split every test run into one Parent Workflow fanning out bounded **Child Workflows** with deterministic IDs (run-{runId}-case-{caseId} for built-in idempotency), and use **Continue-As-New** for exploratory bug-bash agents—always paired with explicit step, time, and token-cost budgets so a stuck agent escalates instead of renewing indefinitely51.  
> 3. **Isolate Hardware and Adapters with Dedicated Task Queues**: Because Temporal Workers poll named Task Queues rather than receiving pushed tasks, offline or saturated device hosts queue work gracefully44. Dedicate queues per runtime footprint (tq-e2e-web on elastic Linux containers, tq-e2e-mobile on macOS/Linux hosts leveraging agent-device worktree/device claims, tq-midscene-desktop on Windows/macOS/Xvfb/RDP nodes, tq-appium-grid for W3C cloud sessions, and tq-alumnium-polyglot for Java/Python workers)8. Configure **Task Queue Priority and Fairness** so urgent PR-gating checks run ahead of bulk nightly suites and no single tenant starves shared physical devices3.  
> 4. **Separate Infrastructure Retries from Semantic Failures**: Use Activity **Retry Policies** and **Heartbeat Timeouts** to recover automatically from transient failures (container eviction, rate limits, cloud device timeouts, ENGINE\_FAILURE boot timeouts)2. Mark deterministic semantic errors (REPLAY\_STALE exit code 2, assertion failures, decision-model confidence blocks) as **non-retryable application errors** so the Workflow immediately routes to its escalation branch—pausing for a Human-in-the-Loop Signal in Svelte or falling back to Midscene's vision adapter2.  
> 5. **Pin Long-Running Workflows with Worker Versioning**: Workflows waiting hours or days for human approval can outlive deployments; enable **Worker Versioning** and treat persisted Workflow/Activity payload schemas as backward-compatible durable contracts across releases44.

## **Control Plane Design: Svelte UI, Plane Test Management, and ReportPortal Triage**

Your control plane divides test governance, failure analytics, and interactive operations across three specialized systems connected to Temporal via a thin **QA.army API Gateway** (which also serves the QA.army CLI and MCP Server)15.

### **Mapping Issue-Tracker-Style Test Management Onto Plane**

The reference tool's test management module establishes an intuitive developer workflow: **Test Projects \-\> Test Suites \-\> Test Cases** (carrying lifecycle statuses such as Ready or In Progress plus file attachments) **\-\> Test Runs** (Untested, Passed, Failed, Blocked) linked directly to Tracker issues and collaborative activity threads43. While Plane does not ship a dedicated test-management module natively, its open-core data model—180+ REST API endpoints, customizable **Work Item Types**, **Custom Properties**, **Modules**, **Cycles**, real-time **Webhooks** (including relation field updates), and a **28-tool MCP server**—maps cleanly onto that hierarchy15:

| QA.army Concept | Plane Entity Mapping | Metadata & Automation Hook |
| :---- | :---- | :---- |
| **Workspace & Project** | Plane **Workspace** & **Project** | Maps 1:1 to QA.army Workspaces, Environments, and GitHub repositories15. |
| **Test Suite / Test Group** | Plane **Module** | Organizes critical journeys (such as Auth, Checkout, Billing) for targeted execution15. |
| **Test Case** | Plane **Work Item** (Custom Type: Test Case) | Stores Custom Properties: adapter (e2e, midscene, appium, alumnium), platform, strict\_cache, priority, and plain-language or YAML steps55. |
| **Test Plan / Release Run** | Plane **Cycle** | Groups scheduled regression runs or release-gating PR batches; triggers Temporal via Plane Webhook15. |
| **Defect / Regression Bug** | Plane **Work Item** (Type: Bug, linked via Relation) | Auto-created or reopened by a Temporal Activity when ReportPortal classifies a failure as a Product Bug, attaching S3 video/trace links and PR context43. |

Consuming Plane strictly over REST APIs and webhooks preserves Plane's **AGPL-3.0** boundary cleanly14 and lets organizations already running Linear, or Jira swap in another backend behind a uniform TestManagementProvider interface.

### **ReportPortal Integration and Svelte UX Boundaries**

Avoid storing high-volume execution telemetry (step timings, token budgets, historical flake rates, and bounding-box traces) inside Plane. Instead, stream normalized run events from every adapter worker into **ReportPortal**, whose ML-based **Auto-Analysis** clusters recurring failure signatures across heterogeneous frameworks—distinguishing Product Bugs from Automation Bugs, Infrastructure Issues, and historical flakes before QA.army opens a Plane issue or fails a GitHub PR check45.  
Meanwhile, keep your **Svelte** frontend strictly a thin, reactive control-plane client—never invoking agent runs directly inside web API handlers, which produces non-durable execution47. Every user interaction in Svelte dispatches a Temporal Client call via the QA.army API Gateway: starting a suite calls startWorkflow(), approving a REPLAY\_STALE self-heal sends a strongly consistent Temporal **Update** or **Signal**, and live inspection panels combine Temporal **Queries** with streamed S3/WebSocket step events (such as Midscene's native WDA MJPEG preview or e2e's step diffs)21.

## **Unified Adapter Contract and Phased Build Plan**

To keep adapter internals completely decoupled from Temporal Workflows and the Svelte UI, every execution framework should sit behind a single **QAAdapter interface** invoked exclusively inside Temporal Activities (native TypeScript for e2e, Midscene, and Appium; gRPC/HTTP or polyglot Temporal SDK workers for Alumnium's Java/Python harnesses6):

| Contract Method | Responsibility Inside Temporal Activity | Primary Framework Implementations |
| :---- | :---- | :---- |
| **planOrFilter(diff, suite)** | Optional pre-run test scoping based on PR changes before spawning Child Workflows. | Implemented natively via e2e's decisionFilter()1; pass-through on other adapters. |
| **execute(spec, env, heartbeat)** | Executes the suite or step, streams checkpoints via activity.heartbeat(), enforces step/token budgets, and returns normalized RunResult (status, failureClass, s3EvidenceRefs, tokenUsage, cacheStatus). | e2e (default), Midscene (@midscene/test / AgentOverChromeBridge), Appium W3C client, Alumnium SDK/MCP1. |
| **classifyFailure(error)** | Maps adapter errors into retryable infrastructure failures vs. non-retryable semantic or cache failures so Temporal selects retries vs. escalation Signals. | Separates ENGINE\_FAILURE/device timeouts (retryable) from REPLAY\_STALE exit code 2, assertion failures, and minConfidence blocks (non-retryable)2. |
| **teardown(sessionHandle)** | Idempotent cleanup invoked by Temporal's Saga compensation block to release cloud browsers, sandbox fixtures, and device locks. | Tears down Playwright contexts, agent-device claims, W3C sessions, and Midscene Bridge sockets8. |

Shipping QA.army in four incremental phases keeps early architectural risk low while preserving every long-term extension seam:

> 1. **Phase 1 — Core Spine (Temporal \+ e2e \+ Svelte \+ S3)**: Implement Parent/Child Workflows, tq-e2e-web and tq-e2e-mobile worker pools, \--strict-cache CI gating with Svelte Human-in-the-Loop healing approval Signals, GitHub PR status checks, and S3 evidence storage1.  
> 2. **Phase 2 — Governance & Triage (Plane Sidecar \+ ReportPortal)**: Connect the decoupled Plane TestManagementProvider (Test Case Work Item Type, Custom Properties, Module/Cycle webhooks, automated Bug linking) and ReportPortal launch streaming for ML Auto-Analysis failure clustering15.  
> 3. **Phase 3 — Vision & Opaque-Surface Expansion (Midscene.js Adapter)**: Deploy tq-midscene-desktop and tq-midscene-bridge workers to unlock pure-pixel RDP/canvas/cross-app desktop control, live Chrome Extension session bridging, and three-role VLM routing—plus optional automatic Workflow fallback from e2e when an action encounters an opaque canvas5.  
> 4. **Phase 4 — Enterprise & Brownfield Scale (Appium \+ Alumnium Adapters)**: Deploy tq-appium-grid for regulated W3C WebDriver real-device farms (AWS Device Farm, Sauce Labs, Espresso, Unity/Windows) and tq-alumnium-polyglot so teams with legacy Java/Python Selenium, Appium, or Maestro suites can adopt QA.army's Temporal orchestration and Plane/ReportPortal governance without rewriting existing tests6.

#### **Works cited**

> 1. Next generation e2e testing framework for web and mobile apps., [https\://github.com/e2e-inc/e2e](https://github.com/e2e-inc/e2e)  
> 2. [https\://e2e.com/docs](https://e2e.com/docs)  
> 3. Durable AI \| Temporal Documentation, [https\://docs.temporal.io/ai](https://docs.temporal.io/ai)  
> 4. Intro to Appium Drivers, [https\://appium.io/docs/en/latest/intro/drivers/](https://appium.io/docs/en/latest/intro/drivers/)  
> 5. [https\://github.com/web-infra-dev/midscene](https://github.com/web-infra-dev/midscene)  
> 6. [https\://github.com/alumnium-hq/alumnium](https://github.com/alumnium-hq/alumnium)  
> 7. How everyone do E2E test in Tauri project? \- Reddit, [https\://www\.reddit.com/r/tauri/comments/1smru72/how\_everyone\_do\_e2e\_test\_in\_tauri\_project/](https://www.reddit.com/r/tauri/comments/1smru72/how_everyone_do_e2e_test_in_tauri_project/)  
> 8. [https\://agent-device.dev/](https://agent-device.dev/)  
> 9. Chrome Bridge environment setup \- AI UI Automation and E2E Testing, [https\://www\.midscenejs.com/bridge-mode](https://www.midscenejs.com/bridge-mode)  
> 10. Appium Mobile Testing: The Complete Guide for iOS and Android in, [https\://qaskills.sh/blog/appium-mobile-testing-complete-guide](https://qaskills.sh/blog/appium-mobile-testing-complete-guide)  
> 11. e2e: agent infrastructure — Software Factory Directory \| GitHits, [https\://githits.com/software-factories/e2e/](https://githits.com/software-factories/e2e/)  
> 12. Tools Directory \- CheckOps, [https\://checkops.com/tools](https://checkops.com/tools)  
> 13. What Is Appium? Architecture, Setup, and Limitations (2026 Guide), [https\://www\.drizz.dev/post/what-is-appium-full-tutorial-modern-alternatives-2026-guide](https://www.drizz.dev/post/what-is-appium-full-tutorial-modern-alternatives-2026-guide)  
> 14. Plane v1.2.0: We moved our entire codebase from Next.js to React, [https\://www\.reddit.com/r/selfhosted/comments/1pt0qzx/plane\_v120\_we\_moved\_our\_entire\_codebase\_from/](https://www.reddit.com/r/selfhosted/comments/1pt0qzx/plane_v120_we_moved_our_entire_codebase_from/)  
> 15. Plane Developer Documentation \- API Reference & Self-Hosting, [https\://developers.plane.so/](https://developers.plane.so/)  
> 16. e2e by e2e-inc \- Glama, [https\://glama.ai/mcp/servers/e2e-inc/e2e](https://glama.ai/mcp/servers/e2e-inc/e2e)  
> 17. macOS \| E2E for .NET \- Hardkoded, [https\://www\.hardkoded.com/e2e-dotnet/get-started/macos/](https://www.hardkoded.com/e2e-dotnet/get-started/macos/)  
> 18. Compatibility \| E2E for .NET \- Hardkoded, [https\://www\.hardkoded.com/e2e-dotnet/compatibility/](https://www.hardkoded.com/e2e-dotnet/compatibility/)  
> 19. [https\://e2e.com/docs/cache](https://e2e.com/docs/cache)  
> 20. Chrome Bridge SDK \- Midscene.js \- AI UI Automation and E2E Testing, [https\://www\.midscenejs.com/sdk/chrome-bridge](https://www.midscenejs.com/sdk/chrome-bridge)  
> 21. iOS environment setup \- AI UI Automation and E2E Testing, [https\://www\.midscenejs.com/platforms/ios](https://www.midscenejs.com/platforms/ios)  
> 22. Desktop environment setup \- AI UI Automation and E2E Testing, [https\://www\.midscenejs.com/platforms/desktop](https://www.midscenejs.com/platforms/desktop)  
> 23. Android environment setup \- AI UI Automation and E2E Testing, [https\://www\.midscenejs.com/platforms/android](https://www.midscenejs.com/platforms/android)  
> 24. What is the Accessibility Tree? How Testing Framework Use It, [https\://testdino.com/blog/accessibility-tree](https://testdino.com/blog/accessibility-tree)  
> 25. The Accessibility Tree: How AI Agents Actually Read Your Website, [https\://indexableai.com/technical-seo-ai-agents/accessibility-tree-ai-agents/](https://indexableai.com/technical-seo-ai-agents/accessibility-tree-ai-agents/)  
> 26. \[MCP\] Accessibility tree snapshot includes off-screen/non-viewport, [https\://github.com/microsoft/playwright/issues/39955](https://github.com/microsoft/playwright/issues/39955)  
> 27. Appium testing in AWS Device Farm, [https\://docs.aws.amazon.com/devicefarm/latest/developerguide/appium-endpoint.html](https://docs.aws.amazon.com/devicefarm/latest/developerguide/appium-endpoint.html)  
> 28. Getting Started \- Appium \- GitHub Pages, [https\://appium.github.io/appium.io/docs/en/about-appium/getting-started/](https://appium.github.io/appium.io/docs/en/about-appium/getting-started/)  
> 29. Appium MCP Server: Setup and AI Mobile Testing \- TestMu AI, [https\://www\.testmuai.com/blog/appium-mcp/](https://www.testmuai.com/blog/appium-mcp/)  
> 30. alumnium/CLAUDE.md at main · alumnium-hq/alumnium · GitHub, [https\://github.com/alumnium-hq/alumnium/blob/main/CLAUDE.md](https://github.com/alumnium-hq/alumnium/blob/main/CLAUDE.md)  
> 31. Alumnium 与现有测试无缝共存：find() 返回原生元素+ Area 区域聚焦, [https\://blog.csdn.net/gitblog\_00148/article/details/144134776](https://blog.csdn.net/gitblog_00148/article/details/144134776)  
> 32. I built an open-source AI-powered library for mobile and web testing, [https\://www\.reddit.com/r/Appium/comments/1kyj7c1/i\_built\_an\_opensource\_aipowered\_library\_for/](https://www.reddit.com/r/Appium/comments/1kyj7c1/i_built_an_opensource_aipowered_library_for/)  
> 33. Alumnium 移动端测试实战：Appium 与Maestro 双驱动 \- CSDN博客, [https\://blog.csdn.net/gitblog\_00539/article/details/168133995](https://blog.csdn.net/gitblog_00539/article/details/168133995)  
> 34. Alumnium: The Open Source AI Layer That Works With Selenium, [https\://testguild.com/what-is-alumnium/](https://testguild.com/what-is-alumnium/)  
> 35. Reticle alternatives and comparisons, [https\://www\.reticle.sh/alternatives](https://www.reticle.sh/alternatives)  
> 36. Complete Details on “Appium (W3C-Capabilities)” \- Medium, [https\://medium.com/@appiumguide/171-appium-capabilities-4-complete-details-on-appium-w3c-capabilities-c596c4065876](https://medium.com/@appiumguide/171-appium-capabilities-4-complete-details-on-appium-w3c-capabilities-c596c4065876)  
> 37. Appium Plans Pricing \- APIs.io, [https\://apis.io/plans/appium/appium-plans-pricing/](https://apis.io/plans/appium/appium-plans-pricing/)  
> 38. Community Frameworks on Sauce Labs, [https\://docs.saucelabs.com/basics/community-frameworks/](https://docs.saucelabs.com/basics/community-frameworks/)  
> 39. 9 Best AWS Device Farm Alternatives in 2026 \- TestMu AI, [https\://www\.testmuai.com/blog/best-aws-device-farm-alternatives/](https://www.testmuai.com/blog/best-aws-device-farm-alternatives/)  
> 40. What Is Appium? Overview, Architecture & How It Works \- Testsigma, [https\://testsigma.com/blog/what-is-appium-overview/](https://testsigma.com/blog/what-is-appium-overview/)  
> 41. 12 BEST AI Test Automation Tools for 2026 The Third Wave, [https\://testguild.com/7-innovative-ai-test-automation-tools-future-third-wave/](https://testguild.com/7-innovative-ai-test-automation-tools-future-third-wave/)  
> 42. MCP-Driven Accessibility Tree Standardization for AI ... \- arXiv, [https\://arxiv.org/pdf/2608.24898](https://arxiv.org/pdf/2608.24898)  
> 43. Test management module documentation of an open-source issue tracker (link omitted).
> 44. Understanding Temporal \| Temporal Documentation, [https\://docs.temporal.io/evaluate/understanding-temporal](https://docs.temporal.io/evaluate/understanding-temporal)  
> 45. Auto-Analysis of launches \| ReportPortal Documentation, [https\://reportportal.io/docs/analysis/AutoAnalysisOfLaunches/](https://reportportal.io/docs/analysis/AutoAnalysisOfLaunches/)  
> 46. ReportPortal.io: ReportPortal Developers resources, [https\://developers.reportportal.io/](https://developers.reportportal.io/)  
> 47. Durable Execution with Temporal \| Pydantic Docs, [https\://pydantic.dev/docs/ai/capabilities/durable\_execution/temporal/](https://pydantic.dev/docs/ai/capabilities/durable_execution/temporal/)  
> 48. Start with QA.army, [https\://docs.qa.army/get-started/quick-start](https://docs.qa.army/get-started/quick-start)  
> 49. Preview Environments \| QA.army \| Documentation, [https\://docs.qa.army/preview-environments](https://docs.qa.army/preview-environments)  
> 50. Choose a QA.army Interface, [https\://docs.qa.army/web-cli-and-mcp](https://docs.qa.army/web-cli-and-mcp)  
> 51. Temporal Design Patterns, [https\://docs.temporal.io/design-patterns](https://docs.temporal.io/design-patterns)  
> 52. Temporal Primer \- Building Long-Running Systems \- Arpit Bhayani, [https\://arpitbhayani.me/blogs/temporal-primer/](https://arpitbhayani.me/blogs/temporal-primer/)  
> 53. Temporal Workflow Engine for AI Agents \- ActiveWizards, [https\://activewizards.com/blog/indestructible-ai-agents-a-guide-to-using-temporal/](https://activewizards.com/blog/indestructible-ai-agents-a-guide-to-using-temporal/)  
> 54. Temporal: Durable Execution Solutions, [https\://temporal.io/](https://temporal.io/)  
> 55. Add work item custom properties to /work-items/ API response, [https\://github.com/makeplane/plane/issues/8654](https://github.com/makeplane/plane/issues/8654)  
> 56. Pull requests · makeplane/plane \- GitHub, [https\://github.com/makeplane/plane/pulls](https://github.com/makeplane/plane/pulls)  
> 57. Customize your work items in Plane with Work Item Types \- YouTube, [https\://www\.youtube.com/watch?v=HIald9eqL6c](https://www.youtube.com/watch?v=HIald9eqL6c)  
> 58. Core Concepts \| QA.army \| Documentation, [https\://docs.qa.army/get-started/core-concepts](https://docs.qa.army/get-started/core-concepts)



