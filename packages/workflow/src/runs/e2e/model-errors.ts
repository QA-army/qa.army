// Classifies LLM / Bedrock infrastructure and throttling failures so rate/quota exhaustion
// (including Amazon Bedrock's "Too many tokens per day, please wait before trying again.",
// which upstream context-overflow heuristics misclassify as CONTEXT_OVERFLOW) stays a retryable
// infrastructure ERROR rather than a product assertion failure or context-window overflow.

export type ModelInfrastructureErrorCode = 'MODEL_THROTTLED' | 'MODEL_PROVIDER_FAILED' | 'MODEL_UNAVAILABLE';

export interface ModelInfrastructureClassification {
  readonly code: ModelInfrastructureErrorCode;
  readonly retryable: true;
}

const MODEL_THROTTLING_RE =
  /throttl|rate[ -]?limit|too many requests|too many tokens\b.*(?:\bper\s+(?:day|minute|second|hour)\b|please\s+wait)|please wait before trying again|quota exceeded|\b429\b/i;

export function isModelThrottlingMessage(text: string): boolean {
  return MODEL_THROTTLING_RE.test(text);
}

export function classifyModelInfrastructureError(
  error: { readonly code?: string | null; readonly message?: string | null } | null | undefined,
): ModelInfrastructureClassification | null {
  if (!error) return null;
  const code = (error.code ?? '').trim().toUpperCase();
  const message = (error.message ?? '').trim();

  if (isModelThrottlingMessage(message) || code === 'MODEL_THROTTLED') {
    return { code: 'MODEL_THROTTLED', retryable: true };
  }
  if (code === 'MODEL_PROVIDER_FAILED' || code === 'MODEL_UNAVAILABLE') {
    return { code, retryable: true };
  }
  return null;
}
