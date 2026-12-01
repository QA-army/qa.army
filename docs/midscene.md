# Midscene visual assertions (optional)

The default quickstart uses the deterministic e2e adapter. It needs no model. The Midscene adapter (`@midscene/web` 1.14.0) instead asks a vision model whether the expected text is visibly present on the page.

## Requirements

- An OpenAI-compatible vision model served on **your** machine. Examples are Ollama or a llama.cpp server running a Qwen-VL model.
- A model family that Midscene supports, such as `qwen2.5-vl`, `qwen3-vl`, `gemini`, `glm-v` or `vlm-ui-tars`. The full list is in [`packages/runner/registry.js`](../packages/runner/registry.js).
- At this engine revision, the model URL must be an **HTTP loopback IP address as seen from the worker** (`http://127.0.0.1:PORT/...`). Hostnames and HTTPS endpoints aren't accepted, and Midscene isn't offered.

## Compose setup

Inside Compose, the worker's `127.0.0.1` is its own container. Relay a port on the worker's loopback to the model on your machine. Add the model's settings to `.env`:

```text
QA_ARMY_LOOPBACK_FORWARDS=8081=sample-app:8081,11434=host.docker.internal:11434
QA_ARMY_LOCAL_MODEL_URL=http://127.0.0.1:11434/v1
QA_ARMY_LOCAL_MODEL_NAME=qwen2.5vl:7b
QA_ARMY_LOCAL_MODEL_FAMILY=qwen2.5-vl
```

```bash
docker compose up -d --wait
```

Compose passes the same three `QA_ARMY_LOCAL_MODEL_*` values to the API and the worker. On Linux, the model server must listen on an address that the Docker bridge can reach. Ollama, for example, needs `OLLAMA_HOST=0.0.0.0`.

Check the network path before your first Run:

```bash
docker compose exec worker node -e "fetch('http://127.0.0.1:11434/v1/models').then(r => r.text()).then(console.log)"
```

```bash
curl -s http://127.0.0.1:4400/v1/engines
```

The second command should list an engine whose adapter is `midscene`. Admit a Run with that descriptor. Discovery doesn't prove the model is healthy. Only a completed Run does.

## Verification status

At this revision, the loopback relay was verified end to end: the worker reached an OpenAI-compatible endpoint on the host at `127.0.0.1`, and `GET /v1/engines` listed the Midscene adapter. A Midscene Run with a real vision model was **not** verified. Treat Midscene results as unverified until you have run one against your own model.
