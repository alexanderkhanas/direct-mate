/**
 * Provider options for every OpenAI model call made through the AI SDK: pass
 * `providerOptions: openAiProviderOptions(effort)`, never a hand-built object.
 *
 * `store: false`. The Responses API (what `openai(modelId)` calls) keeps every
 * request and response unless told not to: they show in the OpenAI dashboard's
 * logs and can be fetched by id. We don't keep stores' conversations there.
 * It has to be set on the call rather than patched into the request: with it,
 * the SDK sends a tool loop's earlier steps in full and asks for reasoning back
 * encrypted (`reasoning.encrypted_content`), instead of pointing at stored
 * items that would no longer exist.
 *
 * OpenAI still holds requests for up to 30 days for abuse monitoring; that
 * can't be turned off from here. Chat Completions calls (the `openai` SDK)
 * don't store by default; they pass `store: false` anyway, so it reads the same.
 * `openai.spec.ts` fails when a model call in `src/` goes without it.
 */
export type OpenAiProviderOptions = { openai: { store: false; reasoningEffort?: string } };

export function openAiProviderOptions(reasoningEffort?: string | null): OpenAiProviderOptions {
  return { openai: { store: false, ...(reasoningEffort ? { reasoningEffort } : {}) } };
}
