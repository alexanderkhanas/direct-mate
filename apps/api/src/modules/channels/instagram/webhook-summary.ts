interface LoggedEntry {
  id?: string;
  messaging?: Array<{
    message?: { mid?: string; is_echo?: boolean };
    message_edit?: { mid?: string };
  }>;
  changes?: Array<{ field?: string; value?: { id?: string } }>;
}

/**
 * What a webhook carried, for the server log: the account, each event's kind and its message or comment id. Never its
 * text, names, senders or links: a contact's words may be kept only where the personal-data scrub reaches them.
 */
export function webhookSummary(body: unknown): string {
  const entries = (body as { entry?: unknown } | null)?.entry;
  if (!Array.isArray(entries) || entries.length === 0) return 'with no entries';
  return (entries as LoggedEntry[])
    .map((entry) => {
      const events = [
        ...(entry?.messaging ?? []).map((event) => {
          if (event?.message) return `${event.message.is_echo ? 'echo' : 'message'} ${event.message.mid ?? '?'}`;
          if (event?.message_edit) return `edit ${event.message_edit.mid ?? '?'}`;
          return 'other';
        }),
        ...(entry?.changes ?? []).map((change) => `${change?.field ?? 'change'} ${change?.value?.id ?? '?'}`),
      ];
      return `account ${entry?.id ?? '?'}: ${events.join(', ') || 'no events'}`;
    })
    .join('; ');
}
