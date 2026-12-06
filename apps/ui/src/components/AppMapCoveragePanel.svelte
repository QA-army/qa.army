<script lang="ts">
  interface ScreenSummary {
    screen: string;
    name: string;
    runs?: number;
    seenOn?: string[];
  }

  interface FrontierEntry {
    screen: string;
    name: string;
    runs: number;
    movesOut: number;
    why: string[];
  }

  interface Props {
    version: string;
    seen: ScreenSummary[];
    notSeen: ScreenSummary[];
    movesSeen: number;
    movesTotal: number;
    frontier?: FrontierEntry[];
    onExploreFrontier?: (screen: FrontierEntry) => void;
  }

  let {
    version,
    seen = [],
    notSeen = [],
    movesSeen = 0,
    movesTotal = 0,
    frontier = [],
    onExploreFrontier,
  }: Props = $props();

  const totalScreens = $derived(seen.length + notSeen.length);
  const coveragePct = $derived(totalScreens === 0 ? 0 : Math.floor((seen.length / totalScreens) * 100));
</script>

<section class="qa-appmap-panel" aria-label="AppMap screen coverage and frontier">
  <header class="qa-appmap-header">
    <div>
      <p class="qa-appmap-eyebrow">APPMAP COVERAGE · BUILD {version}</p>
      <h3 class="qa-appmap-title">{seen.length} / {totalScreens} Live Screens Reached ({coveragePct}%)</h3>
    </div>
    <div class="qa-appmap-stat">
      <span>{movesSeen} / {movesTotal} transitions</span>
    </div>
  </header>

  <div class="qa-appmap-bar" role="progressbar" aria-valuenow={coveragePct} aria-valuemin={0} aria-valuemax={100}>
    <div class="qa-appmap-bar-fill" style={`width: ${coveragePct}%`}></div>
  </div>

  {#if frontier.length > 0}
    <div class="qa-appmap-frontier">
      <h4 class="qa-appmap-subtitle">Frontier Screens (Highest Discovery Value)</h4>
      <ul class="qa-appmap-list">
        {#each frontier as item (item.screen)}
          <li class="qa-appmap-row">
            <div>
              <strong>{item.name}</strong>
              <span class="qa-appmap-meta">({item.screen} · {item.runs} runs · {item.why.join(', ')})</span>
            </div>
            {#if onExploreFrontier}
              <button type="button" class="qa-square-btn" onclick={() => onExploreFrontier(item)}>
                Explore Screen
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</section>

<style>
  .qa-appmap-panel,
  .qa-appmap-bar,
  .qa-appmap-bar-fill,
  .qa-appmap-row,
  .qa-square-btn {
    border-radius: 0;
  }
  .qa-appmap-panel {
    border: 1px solid var(--qa-border, #262626);
    padding: 16px;
    background: var(--qa-surface, #111111);
    color: var(--qa-fg, #f5f5f5);
  }
  .qa-appmap-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    margin-bottom: 12px;
  }
  .qa-appmap-eyebrow {
    font-size: 11px;
    letter-spacing: 0.08em;
    margin: 0 0 4px;
    opacity: 0.75;
  }
  .qa-appmap-title {
    margin: 0;
    font-size: 16px;
  }
  .qa-appmap-bar {
    height: 8px;
    background: #262626;
    border: 1px solid #3a3a3a;
    margin-bottom: 16px;
  }
  .qa-appmap-bar-fill {
    height: 100%;
    background: #22c55e;
  }
  .qa-appmap-subtitle {
    margin: 0 0 8px;
    font-size: 13px;
  }
  .qa-appmap-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    gap: 8px;
  }
  .qa-appmap-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding: 8px 10px;
    border: 1px solid #2a2a2a;
  }
  .qa-appmap-meta {
    margin-left: 8px;
    font-size: 12px;
    opacity: 0.75;
  }
  .qa-square-btn {
    border: 1px solid currentColor;
    background: transparent;
    color: inherit;
    padding: 6px 12px;
    cursor: pointer;
    font-size: 12px;
  }
</style>
