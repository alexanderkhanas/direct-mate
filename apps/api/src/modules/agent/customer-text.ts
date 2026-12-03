import type { AgentHistoryEntry } from './agent.types';

/** The customer's newest message(s): what they wrote since the last reply, attachment labels included. */
export function trailingCustomerText(history: AgentHistoryEntry[]): string {
  return trailing(history, (entry) => entry.text);
}

/**
 * Only what the customer typed since the last reply: the words the grounding check accepts as theirs. Attachment
 * labels are left out, so a post's caption or a quoted shop message can't vouch for a price.
 */
export function trailingCustomerWords(history: AgentHistoryEntry[]): string {
  return trailing(history, (entry) => entry.said ?? entry.text);
}

/** Everything the customer typed or dictated in the history (not attachment labels): what a nick or phone must be in. */
export function allCustomerWords(history: AgentHistoryEntry[]): string {
  return history
    .flatMap((entry) => (entry.role === 'customer' ? [entry.said ?? entry.text] : []))
    .join('\n');
}

function trailing(
  history: AgentHistoryEntry[],
  pick: (entry: Extract<AgentHistoryEntry, { role: 'customer' }>) => string,
): string {
  const texts: string[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (entry.role === 'note') continue;
    if (entry.role !== 'customer') break;
    texts.unshift(pick(entry));
  }
  return texts.join('\n');
}
