import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import type { ConfigService } from '@nestjs/config';
import { openAiProviderOptions } from './openai';
import { AgentModelFactory } from '../modules/agent/model.factory';

const SRC = join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [path] : [];
  });
}

const count = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;

describe('openAiProviderOptions', () => {
  it('never stores, with or without a reasoning effort', () => {
    expect(openAiProviderOptions()).toEqual({ openai: { store: false } });
    expect(openAiProviderOptions(null)).toEqual({ openai: { store: false } });
    expect(openAiProviderOptions('low')).toEqual({ openai: { store: false, reasoningEffort: 'low' } });
  });

  it("is what the agent's model factory hands the agent, the notes drafter and the history import", () => {
    const values: Record<string, string> = { 'openai.apiKey': 'sk-test', 'agent.reasoningEffort': 'medium' };
    const factory = new AgentModelFactory({ get: (key: string) => values[key] } as unknown as ConfigService);
    expect(factory.resolve({}).providerOptions).toEqual({ openai: { store: false, reasoningEffort: 'medium' } });
  });
});

/**
 * A static check, so a new model call can't quietly go stored: per file, at
 * least as many unstored option blocks as calls. Transcription and moderation
 * calls store nothing and aren't counted.
 */
describe('every OpenAI model call in src/ goes unstored', () => {
  const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path), text: readFileSync(path, 'utf8') }));

  it('passes openAiProviderOptions, itself or through the model factory, to each AI SDK call', () => {
    let total = 0;
    const missing = files.flatMap(({ path, text }) => {
      const calls = count(text, /\b(?:generateText|streamText|generateObject|streamObject)\(\s*\{|new ToolLoopAgent\(\s*\{/g);
      const unstored = count(text, /providerOptions:\s*(?:openAiProviderOptions\(|resolved\.providerOptions\b)/g);
      total += calls;
      return calls > unstored ? [`${path}: ${calls} call(s), ${unstored} unstored`] : [];
    });
    expect(missing).toEqual([]);
    expect(total).toBeGreaterThanOrEqual(8); // the scan found the calls at all
  });

  it('passes store: false to each Chat Completions or Responses call of the openai SDK', () => {
    let total = 0;
    const missing = files.flatMap(({ path, text }) => {
      const calls = count(text, /\.(?:chat\.completions|responses)\s*\.create\(/g);
      const unstored = count(text, /\bstore:\s*false\b/g);
      total += calls;
      return calls > unstored ? [`${path}: ${calls} call(s), ${unstored} with store: false`] : [];
    });
    expect(missing).toEqual([]);
    expect(total).toBeGreaterThanOrEqual(4);
  });
});
