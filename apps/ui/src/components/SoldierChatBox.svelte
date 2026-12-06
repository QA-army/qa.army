<script lang="ts">
  interface ChatArtifactLink {
    kind: 'run' | 'explore' | 'hunt' | 'fix-pr';
    id: string;
    label: string;
    href: string;
  }

  interface ChatMessage {
    id: string;
    role: 'user' | 'soldier';
    personaName?: string;
    body: string;
    links?: ChatArtifactLink[];
  }

  interface Props {
    soldierLabel?: string;
    messages: ChatMessage[];
    busy?: boolean;
    onSend: (prompt: string) => void | Promise<void>;
  }

  let {
    soldierLabel = 'Hermes Soldier',
    messages = [],
    busy = false,
    onSend,
  }: Props = $props();

  let draft = $state('');

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || busy) return;
    draft = '';
    await onSend(trimmed);
  }
</script>

<section class="qa-soldier-chat" aria-label="Workspace Hermes Soldier Chat">
  <header class="qa-chat-header">
    <strong>{soldierLabel}</strong>
    <span class="qa-chat-badge">API-GOVERNED</span>
  </header>

  <div class="qa-chat-log" role="log" aria-live="polite">
    {#each messages as msg (msg.id)}
      <article class="qa-chat-msg" data-role={msg.role}>
        <div class="qa-chat-author">
          {msg.role === 'user' ? 'You' : (msg.personaName ?? soldierLabel)}
        </div>
        <p class="qa-chat-body">{msg.body}</p>
        {#if msg.links && msg.links.length > 0}
          <div class="qa-chat-links">
            {#each msg.links as link (link.id)}
              <a class="qa-chat-link" href={link.href}>[{link.kind.toUpperCase()}] {link.label}</a>
            {/each}
          </div>
        {/if}
      </article>
    {/each}
  </div>

  <form class="qa-chat-form" onsubmit={submit}>
    <input
      class="qa-chat-input"
      type="text"
      bind:value={draft}
      placeholder="Ask Soldier to launch 10 persona bug hunters, check AppMap gaps, or explain a failure..."
      disabled={busy}
    />
    <button class="qa-chat-submit" type="submit" disabled={busy || draft.trim() === ''}>
      {busy ? 'Running...' : 'Send'}
    </button>
  </form>
</section>

<style>
  .qa-soldier-chat,
  .qa-chat-badge,
  .qa-chat-msg,
  .qa-chat-link,
  .qa-chat-input,
  .qa-chat-submit {
    border-radius: 0;
  }
  .qa-soldier-chat {
    border: 1px solid var(--qa-border, #262626);
    background: var(--qa-surface, #111111);
    color: var(--qa-fg, #f5f5f5);
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
  }
  .qa-chat-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .qa-chat-badge {
    border: 1px solid #3a3a3a;
    padding: 2px 6px;
    font-size: 11px;
  }
  .qa-chat-log {
    display: grid;
    gap: 8px;
    max-height: 320px;
    overflow-y: auto;
  }
  .qa-chat-msg {
    border: 1px solid #262626;
    padding: 10px;
  }
  .qa-chat-author {
    font-size: 11px;
    opacity: 0.75;
    margin-bottom: 4px;
  }
  .qa-chat-body {
    margin: 0;
    font-size: 13px;
    white-space: pre-wrap;
  }
  .qa-chat-links {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }
  .qa-chat-link {
    border: 1px solid #3a3a3a;
    padding: 4px 8px;
    font-size: 12px;
    color: inherit;
    text-decoration: none;
  }
  .qa-chat-form {
    display: flex;
    gap: 8px;
  }
  .qa-chat-input {
    flex: 1;
    border: 1px solid #3a3a3a;
    background: transparent;
    color: inherit;
    padding: 8px 10px;
  }
  .qa-chat-submit {
    border: 1px solid currentColor;
    background: transparent;
    color: inherit;
    padding: 8px 16px;
    cursor: pointer;
  }
</style>
