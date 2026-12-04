export interface LlmRequest { system: string; user: string; schema: Record<string, unknown>; signal: AbortSignal }
/** Returns the model's raw JSON text. Throws on transport/HTTP errors. */
export interface LlmProvider { name: string; model: string; completeJson(req: LlmRequest): Promise<string> }
export type FetchFn = typeof fetch;
