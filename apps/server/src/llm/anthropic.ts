import type { FetchFn, LlmProvider, LlmRequest } from './types';

/** Anthropic Messages API via fetch with a forced tool call (structured output). Optional provider. */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-haiku-4-5';

export class AnthropicProvider implements LlmProvider {
  name = 'anthropic';
  constructor(private apiKey: string, public model = DEFAULT_ANTHROPIC_MODEL, private fetchFn: FetchFn = fetch) {}

  async completeJson({ system, user, schema, signal }: LlmRequest): Promise<string> {
    const res = await this.fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: this.model, max_tokens: 1024, temperature: 0.2, system,
        messages: [{ role: 'user', content: user }],
        tools: [{ name: 'submit_plan', description: 'Submit the render plan', input_schema: schema }],
        tool_choice: { type: 'tool', name: 'submit_plan' },
      }),
    });
    if (!res.ok) throw new Error(`anthropic HTTP ${res.status}`);
    const data = (await res.json()) as { content?: { type: string; input?: unknown }[] };
    const block = data.content?.find((b) => b.type === 'tool_use');
    if (!block?.input) throw new Error('anthropic no tool_use');
    return JSON.stringify(block.input);
  }
}
