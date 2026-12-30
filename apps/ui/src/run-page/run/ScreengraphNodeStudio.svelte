<script lang="ts">
  import StepKindBadge from './StepKindBadge.svelte';
  import OutcomeIcon from './OutcomeIcon.svelte';
  import { formatDuration } from './run-detail-model';
  import {
    AGENT_READINESS_DIMENSIONS,
    CRITICAL_JOURNEYS,
    CUTLINE_TIERS,
    FRICTION_FINDINGS,
    RBAC_MATRIX,
    ROLE_META,
    STUDIO_PERSONAS,
    type CutlineTier,
    type DeviceSurface,
    type JourneyCutlineItem,
    type PersonaId,
    type ScreenPrimitiveSummary,
    type ScreenStudioProfile,
    type StudioPersona,
  } from './screengraph-studio-data';
  import type { ScreenNodeDetailV0, ScreenNodeV0 } from './screengraph-contracts';

  let {
    mode,
    screenId,
    screenName,
    screenshotUrl,
    profile,
    activePersona,
    deviceSurface = 'desktop',
    cutline,
    selectedVariantIdx,
    primitives = undefined,
    allPrimitives = undefined,
    personas = STUDIO_PERSONAS,
    journeys = CRITICAL_JOURNEYS,
    v0Screen = null,
    onSelectPersona,
    onSelectSurface = undefined,
    onSelectCutline,
    onSelectVariant,
    onSelectScreen,
    onWatchJourney,
  }: {
    mode: 'node' | 'intel';
    screenId: string;
    screenName: string;
    screenshotUrl?: string;
    profile: ScreenStudioProfile;
    activePersona: PersonaId;
    deviceSurface?: DeviceSurface;
    cutline: CutlineTier;
    selectedVariantIdx: number;
    primitives?: ScreenPrimitiveSummary | undefined;
    allPrimitives?: ReadonlyMap<string, ScreenPrimitiveSummary> | undefined;
    personas?: readonly StudioPersona[];
    journeys?: readonly JourneyCutlineItem[];
    v0Screen?: ScreenNodeV0 | ScreenNodeDetailV0 | null;
    onSelectPersona: (id: PersonaId) => void;
    onSelectSurface?: ((surface: DeviceSurface) => void) | undefined;
    onSelectCutline: (tier: CutlineTier) => void;
    onSelectVariant: (idx: number) => void;
    onSelectScreen: (id: string, openStudio?: boolean) => void;
    onWatchJourney: (journey: JourneyCutlineItem) => void;
  } = $props();

  type CompareView = 'original' | 'polished' | 'wipe';
  type SpokeId = 'intent' | 'journeys' | 'code' | 'controls' | 'rbac';

  let openSpoke = $state<SpokeId>('controls');
  let compareView = $state<CompareView>('polished');
  let wipePct = $state(58);
  let generating = $state(false);
  let verifying = $state(false);
  let verifiedKey = $state<string | null>(null);
  let askPrOpen = $state(false);
  let prDrafted = $state<string | null>(null);
  let expandedArId = $state<string>('ar_errors');
  let enabledTweaks = $state<Record<string, boolean>>({});

  let persona = $derived(personas.find(item => item.id === activePersona) ?? personas[0] ?? STUDIO_PERSONAS[0]!);
  let proposal = $derived(profile.polishes[activePersona] ?? profile.polishes.persona_solo_founder_coding_agents);
  let roleMeta = $derived(ROLE_META[profile.role]);
  let visibleJourneys = $derived(journeys.filter(j => j.minTier <= cutline));
  let touchingJourneys = $derived(journeys.filter(j => j.screenPath.includes(screenId)));
  let totalArScore = $derived(AGENT_READINESS_DIMENSIONS.reduce((sum, d) => sum + d.score, 0));
  let totalArMax = $derived(AGENT_READINESS_DIMENSIONS.reduce((sum, d) => sum + d.max, 0));
  let v0Detail = $derived(v0Screen && 'elements' in v0Screen ? v0Screen : null);
  let displayControls = $derived.by(() => {
    if (v0Screen && v0Screen.interactive_elements.length > 0) {
      return v0Screen.interactive_elements.slice(0, 15).map((el, idx) => ({
        id: `${v0Screen.id}-v0-${idx}`,
        label: el.name || el.semantic_target || el.role,
        kind: el.kind === 'other' ? 'region' : el.kind,
        testId: el.selector ?? el.semantic_target ?? el.role,
        focusable: true,
        frictionNote: undefined,
      }));
    }
    return profile.controls;
  });

  function tweakEnabled(id: string, def: boolean): boolean {
    return enabledTweaks[id] ?? def;
  }
  function toggleTweak(id: string, def: boolean) {
    enabledTweaks = { ...enabledTweaks, [id]: !tweakEnabled(id, def) };
    verifiedKey = null;
  }

  let activeTweakCount = $derived(proposal.surgicalTweaks.filter(t => tweakEnabled(t.id, t.defaultEnabled)).length);

  function triggerPolishGeneration() {
    generating = true;
    verifiedKey = null;
    compareView = 'polished';
    window.setTimeout(() => {
      generating = false;
    }, 420);
  }

  function triggerReverify() {
    verifying = true;
    const key = `${screenId}:${activePersona}:${activeTweakCount}`;
    window.setTimeout(() => {
      verifying = false;
      verifiedKey = key;
    }, 460);
  }

  let isVerifiedNow = $derived(verifiedKey === `${screenId}:${activePersona}:${activeTweakCount}`);

  function confirmDraftPr() {
    askPrOpen = false;
    prDrafted = `Draft PR #543 opened · "${proposal.title}" (5 Runs metered · awaiting human review)`;
  }
</script>

{#if mode === 'node'}
  <div class="sg-studio" data-testid="sg-node-studio">
    <!-- Left Column: Ultimate Knowledge Node (5 Spokes) -->
    <section class="sg-glass-card sg-studio__spokes" aria-label="Knowledge Node Spokes">
      <header class="sg-card-head">
        <div>
          <span class="sg-eyebrow">Ultimate Knowledge Node</span>
          <h3>{screenName}</h3>
        </div>
        <span class="sg-role-pill" style:--pill-accent={roleMeta.accent}>{roleMeta.label}</span>
      </header>

      <div class="sg-spoke-list">
        <!-- 1. Intent & Role -->
        <div class="sg-spoke" class:is-open={openSpoke === 'intent'}>
          <button type="button" class="sg-spoke__trigger sg-lg-btn" onclick={() => { openSpoke = openSpoke === 'intent' ? 'controls' : 'intent'; }}>
            <span>1 · Intent & Product Area</span>
            <span class="sg-spoke__meta">{profile.area}</span>
          </button>
          {#if openSpoke === 'intent'}
            <div class="sg-spoke__body">
              <p class="sg-copy">{profile.intentSummary}</p>
              <div class="sg-kv-row"><span>Role</span><strong>{roleMeta.label} Screen</strong></div>
              <div class="sg-kv-row"><span>Agent Readiness</span><strong>{profile.arScore} / 100</strong></div>
              {#if v0Screen}
                <div class="sg-kv-row"><span>Route</span><code>{v0Screen.route}</code></div>
                <div class="sg-kv-row"><span>Fingerprint</span><code>{v0Screen.fingerprint.value.slice(0, 12)}…</code></div>
                {#if v0Screen.model_note}
                  <div class="sg-kv-row"><span>Model Class</span><strong>{v0Screen.model_note.screen_class} ({Math.round(v0Screen.model_note.confidence * 100)}%)</strong></div>
                  <p class="sg-copy">{v0Screen.model_note.next_action} — {v0Screen.model_note.rationale}</p>
                {/if}
              {/if}
            </div>
          {/if}
        </div>

        <!-- 2. Critical Journeys -->
        <div class="sg-spoke" class:is-open={openSpoke === 'journeys'}>
          <button type="button" class="sg-spoke__trigger sg-lg-btn" onclick={() => { openSpoke = openSpoke === 'journeys' ? 'controls' : 'journeys'; }}>
            <span>2 · Journeys Through Node</span>
            <span class="sg-spoke__meta">{touchingJourneys.length} flows</span>
          </button>
          {#if openSpoke === 'journeys'}
            <div class="sg-spoke__body">
              {#if touchingJourneys.length === 0}
                <p class="sg-copy">Entry or utility screen reached outside top conversion flows.</p>
              {:else}
                <ul class="sg-mini-list">
                  {#each touchingJourneys as j (j.rank)}
                    <li>
                      <div class="sg-mini-list__row">
                        <span class="sg-rank">#{j.rank}</span>
                        <span class="sg-mini-title">{j.title}</span>
                        <button type="button" class="sg-lg-btn sg-lg-btn--xs" onclick={() => onWatchJourney(j)}>Watch</button>
                      </div>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          {/if}
        </div>

        <!-- 3. Code & Drift Lineage -->
        <div class="sg-spoke" class:is-open={openSpoke === 'code'}>
          <button type="button" class="sg-spoke__trigger sg-lg-btn" onclick={() => { openSpoke = openSpoke === 'code' ? 'controls' : 'code'; }}>
            <span>3 · Code & Build Drift</span>
            <span class="sg-spoke__meta">+{profile.drift.visualDeltaPct.toFixed(1)}%</span>
          </button>
          {#if openSpoke === 'code'}
            <div class="sg-spoke__body">
              <div class="sg-code-line"><code>{profile.codeFile}</code></div>
              <p class="sg-copy">{profile.drift.note}</p>
              <div class="sg-kv-row"><span>Baseline</span><span>{profile.drift.baselineLabel}</span></div>
              <div class="sg-kv-row"><span>Candidate</span><span>{profile.drift.currentLabel}</span></div>
            </div>
          {/if}
        </div>

        <!-- 4. Controls & 1/N Variants -->
        <div class="sg-spoke" class:is-open={openSpoke === 'controls'}>
          <button type="button" class="sg-spoke__trigger sg-lg-btn" onclick={() => { openSpoke = openSpoke === 'controls' ? 'intent' : 'controls'; }}>
            <span>4 · Controls & Variants</span>
            <span class="sg-spoke__meta">{profile.controls.length} ctrl · 1/{profile.variants.length}</span>
          </button>
          {#if openSpoke === 'controls'}
            <div class="sg-spoke__body">
              <div class="sg-variant-stepper" role="group" aria-label="Screen variants">
                <button type="button" class="sg-lg-btn sg-lg-btn--icon" aria-label="Previous variant"
                  onclick={() => onSelectVariant((selectedVariantIdx - 1 + profile.variants.length) % profile.variants.length)}>‹</button>
                <span class="sg-variant-label">
                  <strong>{selectedVariantIdx + 1} / {profile.variants.length}</strong>
                  <span>{profile.variants[selectedVariantIdx]?.label}</span>
                </span>
                <button type="button" class="sg-lg-btn sg-lg-btn--icon" aria-label="Next variant"
                  onclick={() => onSelectVariant((selectedVariantIdx + 1) % profile.variants.length)}>›</button>
              </div>
              <ul class="sg-controls-list">
                {#each displayControls.slice(0, 12) as ctrl (ctrl.id)}
                  <li class:has-friction={!!ctrl.frictionNote}>
                    <span class="sg-ctrl-kind">{ctrl.kind}</span>
                    <span class="sg-ctrl-name">{ctrl.label}</span>
                    <code>{ctrl.testId}</code>
                  </li>
                {/each}
              </ul>
            </div>
          {/if}
        </div>

        <!-- 5. RBAC & Evidence Receipt -->
        <div class="sg-spoke" class:is-open={openSpoke === 'rbac'}>
          <button type="button" class="sg-spoke__trigger sg-lg-btn" onclick={() => { openSpoke = openSpoke === 'rbac' ? 'controls' : 'rbac'; }}>
            <span>5 · RBAC & Receipt</span>
            <span class="sg-spoke__meta">SHA-256</span>
          </button>
          {#if openSpoke === 'rbac'}
            <div class="sg-spoke__body">
              <p class="sg-copy">{profile.rbacSummary}</p>
              {#if v0Detail}
                <div class="sg-kv-row"><span>Node Collections</span><strong>{v0Detail.elements.items.length} elem · {v0Detail.states.items.length} state · {v0Detail.journeys.items.length} cuj</strong></div>
              {/if}
              {#if primitives?.judgedFrom}
                <div class="sg-kv-row"><span>Judge</span><strong>{primitives.judgedFrom}</strong></div>
              {/if}
              <div class="sg-kv-row"><span>Verification</span><strong>Receipt Bound</strong></div>
              <div class="sg-kv-row"><span>Identity Spec</span><code>qa-army-tree v1</code></div>
            </div>
          {/if}
        </div>
      </div>
    </section>

    <!-- Center Column: Interactive Screen Stage + Subtle Polish Preview -->
    <section class="sg-glass-card sg-studio__stage" aria-label="On-the-fly Subtle UI Polish Stage">
      <header class="sg-stage-toolbar">
        <div class="sg-persona-strip" role="group" aria-label="Select persona lens">
          {#each personas as p (p.id)}
            <button type="button" class="sg-lg-btn sg-persona-pill" class:is-active={activePersona === p.id}
              style:--p-color={p.color} onclick={() => { onSelectPersona(p.id); verifiedKey = null; }}>
              <span class="sg-dot" style:background={p.color}></span>
              {p.shortName}
            </button>
          {/each}
        </div>

        <div class="sg-compare-tabs" role="tablist" aria-label="Comparison view">
          <button type="button" role="tab" aria-selected={compareView === 'original'} class="sg-lg-btn sg-seg-btn"
            class:is-active={compareView === 'original'} onclick={() => { compareView = 'original'; }}>Original</button>
          <button type="button" role="tab" aria-selected={compareView === 'polished'} class="sg-lg-btn sg-seg-btn"
            class:is-active={compareView === 'polished'} onclick={() => { compareView = 'polished'; }}>Polished ✦</button>
          <button type="button" role="tab" aria-selected={compareView === 'wipe'} class="sg-lg-btn sg-seg-btn"
            class:is-active={compareView === 'wipe'} onclick={() => { compareView = 'wipe'; }}>Wipe</button>
        </div>
      </header>

      <div class="sg-studio-prims" data-testid="sg-studio-primitives">
        {#if primitives}
          <span class="sg-studio-prims__outcome"><OutcomeIcon outcome={primitives.outcome} /><span>{primitives.outcome}</span></span>
          {#each primitives.stepKinds as k (k)}
            <StepKindBadge type={k} reveal="full" />
          {/each}
          {#if primitives.stepNumbers.length > 0}
            <span class="sg-step-pill">Step {primitives.stepNumbers.join(', ')}</span>
          {/if}
          {#if primitives.firstOffsetMs !== null}
            <span class="sg-step-pill">▶ {formatDuration(primitives.firstOffsetMs)}</span>
          {/if}
          {#each primitives.substepTags as tag (tag)}
            <span class="substep-tag">{tag}</span>
          {/each}
          <span class="sg-step-pill">{primitives.basis}</span>
        {/if}
        {#if onSelectSurface}
          <div class="sg-surface-mini" role="group" aria-label="Studio preview surface">
            <button type="button" class="sg-lg-btn sg-lg-btn--xs" class:is-active={deviceSurface === 'desktop'}
              onclick={() => onSelectSurface('desktop')}>Desktop 1280×720</button>
            <button type="button" class="sg-lg-btn sg-lg-btn--xs" class:is-active={deviceSurface === 'mobile'}
              onclick={() => onSelectSurface('mobile')}>Mobile 390×844</button>
          </div>
        {:else}
          <span class="sg-step-pill">{deviceSurface === 'mobile' ? 'Mobile · 390×844' : 'Desktop · 1280×720'}</span>
        {/if}
      </div>

      <div class="sg-preview-frame" class:is-generating={generating}
        class:is-desktop-device={deviceSurface === 'desktop'}
        class:is-mobile-device={deviceSurface === 'mobile'}
        data-surface={deviceSurface}>
        <!-- Base Original View -->
        <div class="sg-preview-layer sg-preview-layer--base">
          {#if screenshotUrl}
            <img src={screenshotUrl} alt="Original capture of {screenName}" class="sg-preview-img" />
          {:else}
            <div class="sg-preview-wireframe">
              <div class="sg-wf-bar"><span>{screenName} · Original</span><span>Variant {selectedVariantIdx + 1}/{profile.variants.length}</span></div>
              <div class="sg-wf-hero"></div>
              <div class="sg-wf-grid"><span></span><span></span><span></span></div>
              <div class="sg-wf-cta is-muted">Primary Action</div>
            </div>
          {/if}
          {#if compareView === 'original'}
            <div class="sg-friction-pin" style:top="22%" style:right="16px">
              <span class="sg-pin-dot"></span>
              <span>Friction: {persona.shortName} hierarchy gap</span>
            </div>
          {/if}
        </div>

        <!-- Subtle Liquid-Glass Polished Overlay -->
        {#if compareView === 'polished' || compareView === 'wipe'}
          <div class="sg-preview-layer sg-preview-layer--polished"
            style:clip-path={compareView === 'wipe' ? `inset(0 ${100 - wipePct}% 0 0)` : undefined}>
            {#if screenshotUrl}
              <img src={screenshotUrl} alt="Polished preview of {screenName}" class="sg-preview-img is-soft" />
            {/if}
            <div class="sg-polish-overlay">
              <div class="sg-polish-card">
                <div class="sg-polish-card__top">
                  <span class="sg-polish-badge">✦ {persona.name} Subtle Polish ({activeTweakCount} active)</span>
                  <span class="sg-polish-tags">
                    {#each proposal.diffTags as tag (tag)}<span>{tag}</span>{/each}
                  </span>
                </div>
                <div class="sg-polish-mockup">
                  <div class="sg-polish-mockup__row">
                    <strong>{screenName}</strong>
                    <span class="sg-trust-chip">{proposal.trustNote}</span>
                  </div>
                  <div class="sg-polish-actions">
                    <span class="sg-mock-cta">{proposal.ctaText}</span>
                    <span class="sg-mock-secondary">{proposal.secondaryText}</span>
                  </div>
                </div>
                <div class="sg-polish-pins">
                  {#each proposal.pinLabels as pin (pin)}
                    <span class="sg-ok-pin">✓ {pin}</span>
                  {/each}
                </div>
              </div>
            </div>
          </div>
        {/if}

        {#if compareView === 'wipe'}
          <div class="sg-wipe-line" style:left="{wipePct}%" aria-hidden="true"><span>↔</span></div>
        {/if}
      </div>

      {#if compareView === 'wipe'}
        <label class="sg-wipe-slider">
          <span>Original</span>
          <input type="range" min="10" max="90" bind:value={wipePct} aria-label="Before and after polish reveal wipe" />
          <span>Polished ✦ ({wipePct}%)</span>
        </label>
      {/if}

      <footer class="sg-stage-footer">
        <p class="sg-accent-note">{proposal.accentNote}</p>
        <button type="button" class="sg-lg-btn sg-lg-btn--primary" onclick={triggerPolishGeneration} disabled={generating}>
          {generating ? 'Synthesizing Polish…' : '✦ Generate Subtle Polish'}
        </button>
      </footer>
    </section>

    <!-- Right Column: Surgical Tweaks + Closed-Loop Persona Re-Verify + Ask-vs-Act Draft PR -->
    <aside class="sg-glass-card sg-studio__inspector" aria-label="Polish Diffs and Persona Verification">
      <header class="sg-card-head">
        <div>
          <span class="sg-eyebrow">Surgical Micro-Diffs</span>
          <h3>{proposal.title}</h3>
        </div>
      </header>

      <p class="sg-copy">{proposal.summary}</p>

      <ul class="sg-tweak-list">
        {#each proposal.surgicalTweaks as tweak (tweak.id)}
          <li>
            <label class="sg-tweak-item">
              <input type="checkbox" checked={tweakEnabled(tweak.id, tweak.defaultEnabled)}
                onchange={() => toggleTweak(tweak.id, tweak.defaultEnabled)} />
              <div>
                <strong>{tweak.label}</strong>
                <span>{tweak.detail}</span>
              </div>
            </label>
          </li>
        {/each}
      </ul>

      <div class="sg-metrics-box">
        <span class="sg-eyebrow">Measured Delta ({persona.shortName})</span>
        {#each proposal.metrics as m (m.label)}
          <div class="sg-metric-row">
            <span>{m.label}</span>
            <span class="sg-metric-vals"><em>{m.before}</em> → <strong>{m.after}</strong></span>
          </div>
        {/each}
      </div>

      <div class="sg-verify-actions">
        <button type="button" class="sg-lg-btn sg-lg-btn--secondary" onclick={triggerReverify} disabled={verifying}>
          {#if verifying}
            Running {persona.shortName} Journey…
          {:else if isVerifiedNow}
            ✓ {persona.shortName} Re-verified Green
          {:else}
            ▶ Re-verify {persona.shortName}
          {/if}
        </button>

        <button type="button" class="sg-lg-btn sg-lg-btn--primary" onclick={() => { askPrOpen = !askPrOpen; }}>
          Draft Fix PR
        </button>
      </div>

      {#if isVerifiedNow}
        <p class="sg-status-pill is-green" role="status">{proposal.verifyPassNote}</p>
      {/if}

      {#if askPrOpen}
        <div class="sg-ask-act" role="region" aria-label="Confirm Draft Fix PR action">
          <span class="sg-eyebrow">Ask vs. Act Confirmation</span>
          <p class="sg-copy">Creates a verified, human-reviewed Draft PR with {activeTweakCount} UI tweaks and a fresh Persona Run receipt. Never auto-merges.</p>
          <div class="sg-ask-act__btns">
            <button type="button" class="sg-lg-btn sg-lg-btn--primary" onclick={confirmDraftPr}>Confirm Draft Fix PR</button>
            <button type="button" class="sg-lg-btn sg-lg-btn--ghost" onclick={() => { askPrOpen = false; }}>Cancel</button>
          </div>
        </div>
      {/if}

      {#if prDrafted}
        <p class="sg-status-pill is-accent" role="status">{prDrafted}</p>
      {/if}
    </aside>
  </div>
{:else}
  <!-- Journeys & Product Intelligence View -->
  <div class="sg-intel" data-testid="sg-journeys-intel">
    <!-- Top Section: 1 / 2 / 3 / 5 / 10 / 15 / 25 Portfolio -->
    <section class="sg-glass-card sg-intel__journeys">
      <header class="sg-intel__head">
        <div>
          <span class="sg-eyebrow">Critical Journey Portfolio</span>
          <h3>Top {cutline} Business-Critical User Journeys</h3>
        </div>
        <div class="sg-cutline-bar" role="group" aria-label="Journey cutline tier">
          {#each CUTLINE_TIERS as tier (tier)}
            <button type="button" class="sg-lg-btn sg-seg-btn" class:is-active={cutline === tier}
              onclick={() => onSelectCutline(tier)}>Top {tier}</button>
          {/each}
        </div>
      </header>

      <div class="sg-journey-grid">
        {#each visibleJourneys as j (j.id)}
          {@const jp = personas.find(p => p.id === j.personaId)}
          <article class="sg-journey-card" class:is-failed={j.outcome === 'failed'}>
            <div class="sg-journey-card__top">
              <OutcomeIcon outcome={j.outcome === 'failed' ? 'FAILED' : j.outcome === 'friction' ? 'ERROR' : 'PASSED'} />
              <span class="sg-rank">#{j.rank}</span>
              <span class="sg-impact">{j.priority} · {j.revenueImpact}</span>
              <span class="sg-outcome is-{j.outcome}">{j.outcome}</span>
            </div>
            <h4>{j.title}</h4>
            {#if allPrimitives}
              <div class="sg-journey-card__prims">
                {#each j.screenPath.slice(0, 3) as sid (sid)}
                  {@const sp = allPrimitives.get(sid)}
                  {#if sp}<StepKindBadge type={sp.primaryKind} reveal="icon" />{/if}
                {/each}
              </div>
            {/if}
            <div class="sg-journey-card__meta">
              <span style:color={jp?.color}>{jp?.shortName}</span>
              <span>{j.catalogSteps.length || j.screenPath.length} steps · {j.platforms.slice(0, 2).join('/')}</span>
            </div>
            <div class="sg-journey-card__foot">
              <button type="button" class="sg-lg-btn sg-lg-btn--xs" onclick={() => onSelectScreen(j.screenPath[j.screenPath.length - 1] ?? screenId, true)}>Open Studio</button>
              <button type="button" class="sg-lg-btn sg-lg-btn--primary sg-lg-btn--xs" onclick={() => onWatchJourney(j)}>▶ Watch</button>
            </div>
          </article>
        {/each}
      </div>
    </section>

    <!-- Bottom Split: RBAC Grid + Friction + 6-Dim Agent Readiness -->
    <div class="sg-intel__split">
      <section class="sg-glass-card sg-intel__rbac">
        <header class="sg-card-head">
          <div>
            <span class="sg-eyebrow">Role Verification</span>
            <h3>Persona × Permission Matrix</h3>
          </div>
        </header>
        <div class="sg-table-scroll">
          <table class="sg-rbac-table">
            <thead>
              <tr>
                <th>Capability</th>
                {#each personas as p (p.id)}
                  <th>{p.shortName}</th>
                {/each}
              </tr>
            </thead>
            <tbody>
              {#each RBAC_MATRIX as row (row.capability)}
                <tr>
                  <td>
                    <button type="button" class="sg-lg-btn sg-table-link" onclick={() => onSelectScreen(row.screenId, true)}>
                      {row.capability}
                    </button>
                  </td>
                  {#each personas as p (p.id)}
                    {@const cell = row.cells[p.id]}
                    <td title={cell.note}>
                      <span class="sg-rbac-dot" class:is-allow={cell.allowed}>{cell.allowed ? '✓ Allow' : 'Locked'}</span>
                    </td>
                  {/each}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>

      <section class="sg-glass-card sg-intel__findings">
        <header class="sg-card-head">
          <div>
            <span class="sg-eyebrow">Product Experience & Agent Score</span>
            <h3>Friction Findings & Agent Readiness ({totalArScore}/{totalArMax})</h3>
          </div>
        </header>

        <div class="sg-intel-tabs">
          <div class="sg-findings-list">
            {#each FRICTION_FINDINGS as f (f.id)}
              {@const fPrim = allPrimitives?.get(f.screenId)}
              <div class="sg-finding-row">
                <div class="sg-finding-row__head">
                  <OutcomeIcon outcome={f.severity === 'high' ? 'FAILED' : 'PASSED'} />
                  {#if fPrim}<StepKindBadge type={fPrim.primaryKind} reveal="icon" />{/if}
                  <span class="sg-sev is-{f.severity}">{f.severity}</span>
                  <strong>{f.screenName} · {f.category}</strong>
                  <button type="button" class="sg-lg-btn sg-lg-btn--xs" onclick={() => onSelectScreen(f.screenId, false)}>Locate</button>
                </div>
                <p class="sg-finding-title">{f.title}</p>
                <p class="sg-finding-ev">{f.evidence}</p>
              </div>
            {/each}
          </div>

          <div class="sg-ar-list" aria-label="6-dimension Agent Readiness breakdown">
            {#each AGENT_READINESS_DIMENSIONS as dim (dim.id)}
              <div class="sg-ar-dim">
                <button type="button" class="sg-lg-btn sg-ar-dim__btn" onclick={() => { expandedArId = expandedArId === dim.id ? '' : dim.id; }}>
                  <span>{dim.label}</span>
                  <strong>{dim.score}/{dim.max}</strong>
                </button>
                <div class="sg-ar-bar"><span class="is-{dim.status}" style:width="{Math.round((dim.score / dim.max) * 100)}%"></span></div>
                {#if expandedArId === dim.id}
                  <div class="sg-ar-detail">
                    <p>{dim.evidence}</p>
                    <p class="sg-ar-fix">Fix: {dim.fix}</p>
                    <button type="button" class="sg-lg-btn sg-lg-btn--xs" onclick={() => onSelectScreen(dim.targetScreenId, true)}>Open Target Screen</button>
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        </div>
      </section>
    </div>
  </div>
{/if}

<style>
  /* Compact light-first Liquid Glass tokens scoped strictly to .sg-stage */
  .sg-studio, .sg-intel {
    height: 100%;
    min-height: 0;
    overflow: auto;
    padding: 12px;
    box-sizing: border-box;
    font-family: var(--font-body);
    color: var(--text);
  }
  .sg-studio {
    display: grid;
    grid-template-columns: 244px minmax(0, 1fr) 268px;
    gap: 12px;
    align-items: start;
  }
  .sg-glass-card {
    background: rgba(255, 255, 255, 0.84);
    backdrop-filter: blur(18px) saturate(150%);
    -webkit-backdrop-filter: blur(18px) saturate(150%);
    border: 1px solid color-mix(in srgb, var(--line-soft) 80%, #8a8dff 20%);
    border-radius: 0;
    padding: 12px;
    box-shadow: 0 4px 18px rgba(15, 16, 30, 0.045), inset 0 1px 0 rgba(255, 255, 255, 0.9);
    min-width: 0;
  }
  :global(:root[data-theme='dark']) .sg-glass-card {
    background: rgba(24, 24, 30, 0.82);
    border-color: rgba(138, 141, 255, 0.24);
    box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.07);
  }

  .sg-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
  .sg-card-head h3, .sg-intel__head h3 { margin: 2px 0 0; font-size: 13px; font-weight: 700; color: var(--ink); line-height: 1.25; }
  .sg-eyebrow { display: block; font: 600 9.5px/1.2 var(--font-mono); text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
  .sg-copy { margin: 0 0 8px; font-size: 11.5px; line-height: 1.45; color: var(--text); }

  .sg-role-pill {
    padding: 2px 7px;
    border-radius: 0;
    font: 600 10px var(--font-mono);
    background: color-mix(in srgb, var(--pill-accent, #6d71ed) 12%, transparent);
    color: var(--pill-accent, #6d71ed);
    border: 1px solid color-mix(in srgb, var(--pill-accent, #6d71ed) 28%, transparent);
    white-space: nowrap;
  }

  /* Buttons scoped safely inside .sg-stage (subtle curvature override) */
  :global(.run-shell .sg-stage) button.sg-lg-btn,
  button.sg-lg-btn {
    border: 1px solid var(--line-soft) !important;
    border-radius: 0 !important;
    background: rgba(255, 255, 255, 0.78);
    color: var(--text);
    font: 600 11px/1.2 var(--font-body);
    padding: 5px 9px;
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(11, 11, 14, 0.04) !important;
    transition: background 140ms ease, border-color 140ms ease, transform 120ms ease;
  }
  :global(:root[data-theme='dark']) :global(.run-shell .sg-stage) button.sg-lg-btn,
  :global(:root[data-theme='dark']) button.sg-lg-btn {
    background: rgba(36, 36, 46, 0.85);
    border-color: rgba(255, 255, 255, 0.14) !important;
  }
  :global(.run-shell .sg-stage) button.sg-lg-btn:hover,
  button.sg-lg-btn:hover {
    border-color: color-mix(in srgb, var(--accent-strong) 55%, var(--line-soft)) !important;
    background: color-mix(in srgb, var(--accent) 8%, #ffffff);
  }
  :global(.run-shell .sg-stage) button.sg-lg-btn--primary,
  button.sg-lg-btn--primary {
    background: linear-gradient(180deg, #7f83f8, #6367e8) !important;
    border-color: #5b5fe0 !important;
    color: #ffffff !important;
    box-shadow: 0 2px 8px rgba(109, 113, 237, 0.25) !important;
  }
  :global(.run-shell .sg-stage) button.sg-lg-btn--secondary,
  button.sg-lg-btn--secondary {
    background: color-mix(in srgb, #1d7a4a 9%, #ffffff);
    border-color: color-mix(in srgb, #1d7a4a 28%, transparent) !important;
    color: #145c36;
  }
  :global(.run-shell .sg-stage) button.sg-lg-btn--xs,
  button.sg-lg-btn--xs { padding: 3px 7px; font-size: 10px; border-radius: 0 !important; }
  :global(.run-shell .sg-stage) button.sg-lg-btn--icon,
  button.sg-lg-btn--icon { width: 24px; height: 24px; padding: 0; display: grid; place-items: center; }

  /* 5 Knowledge Spokes */
  .sg-spoke-list { display: grid; gap: 6px; }
  .sg-spoke { border: 1px solid var(--line-soft); border-radius: 0; background: rgba(247, 245, 241, 0.65); overflow: hidden; }
  :global(:root[data-theme='dark']) .sg-spoke { background: rgba(18, 18, 22, 0.65); }
  :global(.run-shell .sg-stage) button.sg-spoke__trigger,
  button.sg-spoke__trigger {
    width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 6px;
    border: 0 !important; border-radius: 0 !important; box-shadow: none !important;
    background: transparent; padding: 7px 9px; text-align: left; font-size: 11px; font-weight: 600;
  }
  .sg-spoke__meta { font: 500 10px var(--font-mono); color: var(--muted); white-space: nowrap; }
  .sg-spoke__body { padding: 0 9px 9px; border-top: 1px solid color-mix(in srgb, var(--line-soft) 65%, transparent); padding-top: 7px; }
  .sg-kv-row { display: flex; justify-content: space-between; gap: 8px; font-size: 11px; padding: 2px 0; color: var(--muted); }
  .sg-kv-row strong, .sg-kv-row code { color: var(--ink); font-weight: 600; font-size: 10.5px; }
  .sg-code-line { padding: 4px 6px; margin-bottom: 6px; border-radius: 0; background: rgba(11, 11, 14, 0.05); font: 10px var(--font-mono); overflow-wrap: anywhere; }

  .sg-variant-stepper { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 8px; }
  .sg-variant-label { display: flex; flex-direction: column; align-items: center; font-size: 10.5px; line-height: 1.2; text-align: center; }
  .sg-variant-label strong { font: 700 10.5px var(--font-mono); color: var(--accent-strong); }
  .sg-controls-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; max-height: 220px; overflow: auto; }
  .sg-controls-list li {
    display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 6px; align-items: center;
    padding: 4px 6px; border-radius: 0; background: rgba(255, 255, 255, 0.72); border: 1px solid var(--line-soft);
  }
  .sg-controls-list li.has-friction { border-color: color-mix(in srgb, var(--run-failed) 45%, var(--line-soft)); }
  .sg-controls-list code { grid-column: 2; font: 9.5px var(--font-mono); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sg-ctrl-kind { font: 600 9px var(--font-mono); text-transform: uppercase; color: var(--accent-strong); }
  .sg-ctrl-name { font-size: 10.5px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .sg-mini-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 5px; }
  .sg-mini-list__row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 6px; font-size: 10.5px; }
  .sg-mini-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sg-rank { font: 700 10px var(--font-mono); color: var(--accent-strong); }

  /* Center Preview Stage */
  .sg-stage-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
  .sg-persona-strip, .sg-compare-tabs, .sg-cutline-bar { display: flex; flex-wrap: wrap; gap: 4px; }
  :global(.run-shell .sg-stage) button.sg-persona-pill,
  button.sg-persona-pill { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; padding: 4px 8px; }
  :global(.run-shell .sg-stage) button.sg-persona-pill.is-active,
  button.sg-persona-pill.is-active,
  :global(.run-shell .sg-stage) button.sg-seg-btn.is-active,
  button.sg-seg-btn.is-active {
    background: color-mix(in srgb, var(--accent) 16%, #ffffff) !important;
    border-color: var(--accent-strong) !important;
    color: var(--ink) !important;
  }
  .sg-dot { width: 7px; height: 7px; border-radius: 0; }

  .sg-studio-prims {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    margin-bottom: 9px;
    padding: 6px 8px;
    border-radius: 0;
    border: 1px solid var(--line-soft);
    background: rgba(247, 245, 241, 0.72);
  }
  .sg-studio-prims__outcome {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font: 700 10px var(--font-mono);
    color: var(--ink);
  }
  .sg-step-pill {
    padding: 2px 6px;
    border: 1px solid var(--line-soft);
    border-radius: 0;
    background: rgba(255, 255, 255, 0.85);
    font: 600 10px var(--font-mono);
    color: var(--muted);
  }
  .sg-surface-mini { margin-left: auto; display: inline-flex; gap: 4px; }
  .sg-journey-card__prims { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }

  .sg-preview-frame {
    position: relative;
    height: 360px;
    border-radius: 0;
    border: 1px solid var(--line-soft);
    background: #f7f5f1;
    overflow: hidden;
  }
  .sg-preview-frame.is-desktop-device {
    width: 100%;
    height: auto;
    aspect-ratio: 16 / 9;
    max-height: 410px;
  }
  .sg-preview-frame.is-mobile-device {
    width: min(100%, 262px);
    height: auto;
    aspect-ratio: 390 / 844;
    max-height: 480px;
    margin: 0 auto;
    border-radius: 0;
    border: 2px solid color-mix(in srgb, var(--ink) 22%, var(--line-soft));
    box-shadow: 0 12px 30px rgba(15, 16, 30, 0.14);
  }
  .sg-preview-frame.is-mobile-device .sg-polish-overlay { padding: 7px; }
  .sg-preview-frame.is-mobile-device .sg-polish-card { padding: 7px 8px; gap: 4px; }
  .sg-preview-frame.is-mobile-device .sg-polish-mockup { padding: 7px; gap: 5px; }
  .sg-preview-frame.is-mobile-device .sg-polish-badge,
  .sg-preview-frame.is-mobile-device .sg-trust-chip,
  .sg-preview-frame.is-mobile-device .sg-ok-pin { font-size: 9px; }
  .sg-preview-frame.is-generating::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(105deg, transparent 30%, rgba(138, 141, 255, 0.24) 50%, transparent 70%);
    animation: sgShimmer 420ms ease-out;
    pointer-events: none;
  }
  @keyframes sgShimmer { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
  .sg-preview-layer { position: absolute; inset: 0; }
  .sg-preview-img { width: 100%; height: 100%; object-fit: cover; object-position: top center; display: block; background: #fffefa; }
  .sg-preview-img.is-soft { opacity: 1; filter: contrast(1.02) saturate(1.04); }

  .sg-preview-wireframe { padding: 14px; display: grid; gap: 10px; height: 100%; align-content: start; box-sizing: border-box; }
  .sg-wf-bar { display: flex; justify-content: space-between; font: 600 10px var(--font-mono); color: var(--muted); }
  .sg-wf-hero { height: 110px; border-radius: 0; background: rgba(11, 11, 14, 0.05); border: 1px dashed var(--line-soft); }
  .sg-wf-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; height: 84px; }
  .sg-wf-grid span { border-radius: 0; background: rgba(11, 11, 14, 0.04); border: 1px solid var(--line-soft); }
  .sg-wf-cta { width: 150px; padding: 8px 12px; border-radius: 0; font: 600 11px var(--font-body); text-align: center; background: #e5e2db; color: var(--muted); }

  .sg-friction-pin {
    position: absolute; display: inline-flex; align-items: center; gap: 6px;
    padding: 4px 8px; border-radius: 0; background: rgba(255, 250, 248, 0.94);
    border: 1px solid color-mix(in srgb, var(--run-failed) 45%, transparent);
    color: var(--run-failed); font: 600 10.5px var(--font-body); box-shadow: 0 3px 10px rgba(0,0,0,0.08);
  }
  .sg-pin-dot { width: 7px; height: 7px; border-radius: 0; background: var(--run-failed); }

  .sg-polish-overlay {
    position: absolute; inset: 0; padding: 10px 12px; display: flex; align-items: flex-end; justify-content: flex-end;
    background: linear-gradient(180deg, transparent 54%, rgba(247, 245, 241, 0.86) 100%);
    pointer-events: none;
  }
  .sg-polish-card {
    width: min(100%, 420px); padding: 10px 12px; border-radius: 0;
    background: rgba(255, 255, 255, 0.94); backdrop-filter: blur(14px);
    border: 1px solid color-mix(in srgb, var(--accent-strong) 45%, var(--line-soft));
    box-shadow: 0 10px 26px rgba(109, 113, 237, 0.18);
    display: grid; gap: 6px;
  }
  .sg-polish-card__top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; }
  .sg-polish-badge { font: 700 10.5px var(--font-mono); color: var(--accent-strong); }
  .sg-polish-tags { display: flex; flex-wrap: wrap; gap: 4px; }
  .sg-polish-tags span { padding: 2px 6px; border-radius: 0; background: color-mix(in srgb, var(--accent) 12%, #fff); font: 600 9.5px var(--font-mono); color: var(--ink); }
  .sg-polish-mockup { padding: 11px; border-radius: 0; background: #fffefa; border: 1px solid var(--line-soft); display: grid; gap: 8px; }
  .sg-polish-mockup__row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; color: var(--ink); }
  .sg-trust-chip { font: 500 10px var(--font-mono); color: #145c36; background: rgba(29, 122, 74, 0.1); padding: 2px 6px; border-radius: 0; }
  .sg-polish-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .sg-mock-cta { padding: 7px 12px; border-radius: 0; background: linear-gradient(180deg, #7f83f8, #6367e8); color: #fff; font: 600 11px var(--font-body); }
  .sg-mock-secondary { font-size: 10.5px; color: var(--muted); }
  .sg-polish-pins { display: flex; flex-wrap: wrap; gap: 6px; }
  .sg-ok-pin { padding: 2px 7px; border-radius: 0; background: rgba(29, 122, 74, 0.09); border: 1px solid rgba(29, 122, 74, 0.25); color: #145c36; font: 600 10px var(--font-mono); }

  .sg-wipe-line { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--accent-strong); pointer-events: none; }
  .sg-wipe-line span {
    position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
    width: 24px; height: 24px; border-radius: 0; background: #fff; border: 1px solid var(--accent-strong);
    display: grid; place-items: center; font-size: 11px; color: var(--accent-strong); box-shadow: 0 2px 8px rgba(0,0,0,0.15);
  }
  .sg-wipe-slider { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 10px; margin-top: 8px; font: 600 10.5px var(--font-mono); color: var(--muted); }
  .sg-wipe-slider input { accent-color: var(--accent-strong); }

  .sg-stage-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; padding-top: 9px; border-top: 1px solid var(--line-soft); }
  .sg-accent-note { margin: 0; font-size: 11px; color: var(--muted); }

  /* Right Inspector */
  .sg-tweak-list { margin: 0 0 10px; padding: 0; list-style: none; display: grid; gap: 6px; }
  .sg-tweak-item { display: grid; grid-template-columns: auto 1fr; gap: 7px; align-items: start; padding: 7px; border-radius: 0; border: 1px solid var(--line-soft); background: rgba(247, 245, 241, 0.7); cursor: pointer; }
  .sg-tweak-item strong { display: block; font-size: 11px; color: var(--ink); }
  .sg-tweak-item span { display: block; font-size: 10px; color: var(--muted); margin-top: 2px; line-height: 1.35; }
  .sg-metrics-box { padding: 8px; border-radius: 0; border: 1px solid var(--line-soft); background: rgba(255, 255, 255, 0.7); display: grid; gap: 5px; margin-bottom: 10px; }
  .sg-metric-row { display: flex; justify-content: space-between; gap: 6px; font-size: 10.5px; color: var(--muted); }
  .sg-metric-vals em { font-style: normal; text-decoration: line-through; opacity: 0.75; }
  .sg-metric-vals strong { color: #145c36; font-weight: 700; }
  .sg-verify-actions { display: grid; gap: 6px; }
  .sg-status-pill { margin: 8px 0 0; padding: 6px 8px; border-radius: 0; font: 600 10.5px/1.35 var(--font-body); }
  .sg-status-pill.is-green { background: rgba(29, 122, 74, 0.1); color: #145c36; border: 1px solid rgba(29, 122, 74, 0.28); }
  .sg-status-pill.is-accent { background: rgba(109, 113, 237, 0.11); color: #4338ca; border: 1px solid rgba(109, 113, 237, 0.3); }
  .sg-ask-act { margin-top: 8px; padding: 9px; border-radius: 0; border: 1px solid var(--accent-strong); background: rgba(244, 245, 255, 0.92); display: grid; gap: 6px; }
  .sg-ask-act__btns { display: flex; gap: 6px; }

  /* Journeys & Intel View */
  .sg-intel { display: grid; gap: 12px; align-content: start; }
  .sg-intel__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
  .sg-journey-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px; }
  .sg-journey-card { padding: 9px; border-radius: 0; border: 1px solid var(--line-soft); background: rgba(247, 245, 241, 0.72); display: grid; gap: 5px; }
  .sg-journey-card.is-failed { border-color: color-mix(in srgb, var(--run-failed) 45%, var(--line-soft)); }
  .sg-journey-card__top, .sg-journey-card__meta, .sg-journey-card__foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 10.5px; }
  .sg-journey-card h4 { margin: 0; font-size: 11.5px; font-weight: 600; color: var(--ink); line-height: 1.3; }
  .sg-impact { font: 600 9.5px var(--font-mono); color: var(--muted); }
  .sg-outcome { padding: 1px 6px; border-radius: 0; font: 600 9.5px var(--font-mono); text-transform: uppercase; }
  .sg-outcome.is-verified { background: rgba(29, 122, 74, 0.12); color: #145c36; }
  .sg-outcome.is-friction { background: rgba(180, 83, 9, 0.12); color: #b45309; }
  .sg-outcome.is-failed { background: rgba(196, 51, 51, 0.12); color: var(--run-failed); }

  .sg-intel__split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr); gap: 12px; }
  .sg-table-scroll { overflow-x: auto; }
  .sg-rbac-table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
  .sg-rbac-table th, .sg-rbac-table td { padding: 6px; border-bottom: 1px solid var(--line-soft); text-align: left; white-space: nowrap; }
  .sg-rbac-table th { font: 600 9.5px var(--font-mono); text-transform: uppercase; color: var(--muted); }
  :global(.run-shell .sg-stage) button.sg-table-link, button.sg-table-link { border: 0 !important; background: transparent !important; box-shadow: none !important; padding: 0; font-size: 10.5px; font-weight: 600; text-align: left; white-space: normal; }
  .sg-rbac-dot { padding: 2px 5px; border-radius: 0; font: 600 9.5px var(--font-mono); background: rgba(11, 11, 14, 0.06); color: var(--muted); }
  .sg-rbac-dot.is-allow { background: rgba(29, 122, 74, 0.11); color: #145c36; }

  .sg-intel-tabs { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px; }
  .sg-findings-list, .sg-ar-list { display: grid; gap: 7px; align-content: start; }
  .sg-finding-row, .sg-ar-dim { padding: 8px; border-radius: 0; border: 1px solid var(--line-soft); background: rgba(247, 245, 241, 0.72); }
  .sg-finding-row__head { display: flex; align-items: center; gap: 6px; font-size: 11px; margin-bottom: 4px; }
  .sg-finding-row__head strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sg-sev { padding: 1px 5px; border-radius: 0; font: 700 9px var(--font-mono); text-transform: uppercase; }
  .sg-sev.is-high { background: rgba(196, 51, 51, 0.14); color: var(--run-failed); }
  .sg-sev.is-medium { background: rgba(180, 83, 9, 0.14); color: #b45309; }
  .sg-sev.is-low { background: rgba(109, 113, 237, 0.14); color: #4338ca; }
  .sg-finding-title { margin: 0 0 3px; font-size: 11px; font-weight: 600; color: var(--ink); line-height: 1.35; }
  .sg-finding-ev { margin: 0; font-size: 10px; color: var(--muted); line-height: 1.35; }

  :global(.run-shell .sg-stage) button.sg-ar-dim__btn, button.sg-ar-dim__btn {
    width: 100%; display: flex; justify-content: space-between; align-items: center;
    border: 0 !important; background: transparent !important; box-shadow: none !important;
    padding: 0 0 5px; font-size: 11px; font-weight: 600;
  }
  .sg-ar-bar { height: 5px; border-radius: 0; background: rgba(11, 11, 14, 0.08); overflow: hidden; }
  .sg-ar-bar span { display: block; height: 100%; border-radius: 0; background: #1d7a4a; }
  .sg-ar-bar span.is-fair { background: #6d71ed; }
  .sg-ar-bar span.is-gap { background: #b45309; }
  .sg-ar-detail { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--line-soft); font-size: 10px; color: var(--muted); display: grid; gap: 4px; }
  .sg-ar-detail p { margin: 0; line-height: 1.35; }
  .sg-ar-fix { color: var(--ink); font-weight: 600; }

  :global(:root[data-theme='dark']) :global(.run-shell .sg-stage) button.sg-lg-btn:hover,
  :global(:root[data-theme='dark']) button.sg-lg-btn:hover {
    background: rgba(91, 87, 214, 0.24);
    border-color: #7c79f2 !important;
    color: #f5f5f7;
  }
  :global(:root[data-theme='dark']) :global(.run-shell .sg-stage) button.sg-persona-pill.is-active,
  :global(:root[data-theme='dark']) button.sg-persona-pill.is-active,
  :global(:root[data-theme='dark']) :global(.run-shell .sg-stage) button.sg-seg-btn.is-active,
  :global(:root[data-theme='dark']) button.sg-seg-btn.is-active {
    background: #5b57d6 !important;
    border-color: #7c79f2 !important;
    color: #ffffff !important;
  }
  :global(:root[data-theme='dark']) :global(.run-shell .sg-stage) button.sg-lg-btn--secondary,
  :global(:root[data-theme='dark']) button.sg-lg-btn--secondary {
    background: rgba(20, 148, 71, 0.2);
    border-color: rgba(74, 222, 128, 0.36) !important;
    color: #86efac;
  }
  :global(:root[data-theme='dark']) .sg-controls-list li,
  :global(:root[data-theme='dark']) .sg-studio-prims,
  :global(:root[data-theme='dark']) .sg-step-pill,
  :global(:root[data-theme='dark']) .sg-tweak-item,
  :global(:root[data-theme='dark']) .sg-metrics-box,
  :global(:root[data-theme='dark']) .sg-journey-card,
  :global(:root[data-theme='dark']) .sg-finding-row,
  :global(:root[data-theme='dark']) .sg-ar-dim,
  :global(:root[data-theme='dark']) .sg-polish-mockup,
  :global(:root[data-theme='dark']) .sg-polish-tags span,
  :global(:root[data-theme='dark']) .sg-wipe-line span {
    background: var(--surface-raised, #1e1e26);
    border-color: var(--line-soft, #2e2e38);
  }
  :global(:root[data-theme='dark']) .sg-preview-frame {
    background: var(--surface, #14141a);
  }
  :global(:root[data-theme='dark']) .sg-polish-overlay {
    background: linear-gradient(180deg, transparent 54%, rgba(16, 16, 22, 0.88) 100%);
  }
  :global(:root[data-theme='dark']) .sg-polish-card,
  :global(:root[data-theme='dark']) .sg-ask-act,
  :global(:root[data-theme='dark']) .sg-friction-pin {
    background: rgba(24, 24, 32, 0.94);
  }
  :global(:root[data-theme='dark']) .sg-trust-chip,
  :global(:root[data-theme='dark']) .sg-ok-pin,
  :global(:root[data-theme='dark']) .sg-outcome.is-verified,
  :global(:root[data-theme='dark']) .sg-rbac-dot.is-allow,
  :global(:root[data-theme='dark']) .sg-metric-vals strong,
  :global(:root[data-theme='dark']) .sg-status-pill.is-green {
    color: #86efac;
  }
  :global(:root[data-theme='dark']) .sg-status-pill.is-accent {
    color: #c7c5ff;
  }

  /* Responsive Mobile (<= 960px / 390px) */
  @media (max-width: 960px) {
    .sg-studio { grid-template-columns: 1fr; padding: 8px; gap: 9px; }
    .sg-studio__stage { order: 1; }
    .sg-studio__inspector { order: 2; }
    .sg-studio__spokes { order: 3; }
    .sg-preview-frame { height: 268px; }
    .sg-intel__split, .sg-intel-tabs { grid-template-columns: 1fr; }
    .sg-intel { padding: 8px; }
  }
</style>
