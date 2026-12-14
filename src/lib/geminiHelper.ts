import { GoogleGenerativeAI } from '@google/generative-ai';

const DEPRECATED_MODEL_MAP: Record<string, string> = {
  'gemini-1.5-flash': 'gemini-3.6-flash',
  'gemini-pro': 'gemini-3.6-flash',
};

const FALLBACK_CHAIN = ['gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];

export function resolveGeminiModel(rawModel?: string | null): string {
  const m = (rawModel || '').trim();
  if (!m) return 'gemini-3.6-flash';
  return DEPRECATED_MODEL_MAP[m] || m;
}

export function isTransientGeminiError(err: any): boolean {
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('service unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit')
  );
}

export async function runWithGeminiFallback<T>(
  genAI: GoogleGenerativeAI,
  preferredModel: string,
  runner: (modelName: string) => Promise<T>
): Promise<{ result: T; modelUsed: string; fellBack: boolean }> {
  const candidates = [preferredModel, ...FALLBACK_CHAIN.filter((m) => m !== preferredModel)];
  let lastError: any;

  for (let i = 0; i < candidates.length; i++) {
    const modelName = candidates[i];
    const maxAttempts = i === 0 ? 2 : 1; // retry primary model once on transient 503/429 before falling back

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const result = await runner(modelName);
        if (i > 0) {
          console.warn(`[GEMINI_FALLBACK] Primary '${preferredModel}' busy; succeeded using '${modelName}'.`);
        }
        return { result, modelUsed: modelName, fellBack: i > 0 };
      } catch (err: any) {
        lastError = err;
        if (!isTransientGeminiError(err)) {
          throw err; // Non-transient error (e.g., 401/400/404) -> fail fast
        }
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 800));
        }
      }
    }
  }

  throw lastError;
}
