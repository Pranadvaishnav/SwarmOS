import type { FetchFn, LlmProvider, LlmRequest } from './types';

/**
 * Verified 2026-12-05 against official Google AI docs:
 *  - models: https://ai.google.dev/gemini-api/docs/models (-> aistudio.google.com/docs/models)
 *  - pricing: https://aistudio.google.com/docs/pricing  (gemini-3.1-flash-lite cheapest: $0.25 in / $1.50 out per 1M)
 *  - REST ref: https://ai.google.dev/api/generate-content (POST /v1beta/models/{model}:generateContent;
 *    generationConfig.responseMimeType + generationConfig.responseJsonSchema; `responseSchema` is marked legacy)
 */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite';
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export class GeminiProvider implements LlmProvider {
  name = 'gemini';
  constructor(private apiKey: string, public model = DEFAULT_GEMINI_MODEL, private fetchFn: FetchFn = fetch) {}

  async completeJson({ system, user, schema, signal }: LlmRequest): Promise<string> {
    const res = await this.fetchFn(`${BASE}/${encodeURIComponent(this.model)}:generateContent`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, temperature: 0.2, maxOutputTokens: 1024 },
      }),
    });
    if (!res.ok) throw new Error(`gemini HTTP ${res.status}`);
    const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('');
    if (!text) throw new Error('gemini empty response');
    return text;
  }
}
