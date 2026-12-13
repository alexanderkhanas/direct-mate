import { describeLook } from '../catalog/attributes/product-attributes';
import type { ScenarioBackground } from '../../scripts/scenarios/types';
import type { AssertionResult } from './scenario-assertions';
import type { ScenarioTurnLog } from './scenario-runner.service';

/** One scenario's run, as the CLI simulator writes it to its JSON log. */
export interface ScenarioRunLog {
  scenario: string;
  name: string;
  description?: string;
  tenantId: string;
  flaky: boolean;
  expectedFailure: string | null;
  timestamp: string;
  turns: ScenarioTurnLog[];
  /** The contact's conversation before the agent joined, as the scenario seeded it (stage 5a). */
  background?: ScenarioBackground;
}

/** The facts a turn expected that didn't match: where to look first. */
export const flagsOf = (turn: ScenarioTurnLog): AssertionResult[] => turn.assertions.filter((a) => !a.pass);

export const isFlagged = (run: ScenarioRunLog): boolean => run.turns.some((t) => flagsOf(t).length > 0);

function show(value: unknown, max = 200): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function flagLine(a: AssertionResult): string {
  return `⚑ ${a.field}: expected ${show(a.expected)}, got ${show(a.actual)}`;
}

const quote = (text: string): string[] => text.split('\n').map((line) => (line ? `> ${line}` : '>'));

/** «Before the agent joined»: the background a scenario seeded, as the screen and the agent were given it. */
function renderBackground(b: ScenarioBackground): string[] {
  const head = [b.kind, b.stage, b.waitingOn && `waiting on ${b.waitingOn}`].filter(Boolean).join(', ');
  return [
    '',
    `Before the agent joined (seeded, last message ${b.lastMessageDaysAgo ?? 30} days ago): ${head}`,
    ...(b.summary ? [`- Summary: ${b.summary}`] : []),
    ...(b.agreed?.length ? [`- Said or settled: ${b.agreed.join('; ')}`] : []),
    ...(b.open?.length ? [`- Left open: ${b.open.join('; ')}`] : []),
  ];
}

function renderTurn(t: ScenarioTurnLog): string[] {
  const out: string[] = [];
  const extras = [
    (t.team || t.review) && 'the team, in Telegram',
    t.secondContact && 'second contact',
    t.advanceHours && `${t.advanceHours} h later`,
    t.mediaReference && `with ${t.mediaReference.type}`,
  ].filter(Boolean);
  out.push('', `### Turn ${t.turnIndex + 1}${extras.length ? ` (${extras.join(', ')})` : ''}`, '');
  if (t.team) {
    // The team's «/answer …», the bot's answer in Telegram, then the agent's follow-up turn when one ran.
    out.push('**Team**', ...quote(t.team.message), '', '**Bot (Telegram)**', ...quote(t.team.reply), '');
    if (!t.team.followUp) {
      out.push(`*${t.team.action} · no follow-up turn · ${(t.durationMs / 1000).toFixed(1)} s*`);
      const flags = flagsOf(t);
      if (t.lookFor.length) out.push('', '**Look for**', ...t.lookFor.map((n) => `- ${n}`));
      if (flags.length) out.push('', ...flags.map((a) => `${flagLine(a)}  `));
      return out;
    }
  } else if (t.review) {
    // Hybrid mode: the team's reply to the draft's card (then the bot's answer and the rework), or its «Надіслати».
    if (t.review.approved) out.push('**Team** taps «Надіслати»', '');
    else out.push('**Team** (a reply to the card)', ...quote(t.review.feedback ?? ''), '', '**Bot (Telegram)**', ...quote(t.review.reply ?? ''), '');
  } else if (t.followUp) {
    // A reminder (stage 7): the contact wrote nothing; the reminders check marked the conversation due one.
    out.push(`**Reminder** (the contact didn't answer; the reminder ended: ${t.followUp})`, '');
  } else {
    out.push('**Contact**', ...quote(t.message), '');
  }

  const decided = t.engagement && `decided by ${t.engagement.rule}${t.engagement.verdict ? ` (${t.engagement.verdict})` : ''}`;
  const status = t.status === 'silent' ? `silent: ${t.silentReason ?? 'no reason'}` : t.status;
  const follow = t.team && `${t.team.action} · follow-up turn`;
  out.push(`*${[follow, decided, status, `${(t.durationMs / 1000).toFixed(1)} s`].filter(Boolean).join(' · ')}*`);

  const retried = t.attempts.length > 1;
  const steps = [
    ...t.toolCalls.map((c) => `- ${retried ? `[${c.attempt}] ` : ''}\`${c.toolName}\` ${show(c.input, 300)}`),
    ...t.attempts.slice(0, -1).map((a, i) => {
      const problems = [...a.grounding.map((g) => `${g.kind} «${g.value}»`), ...a.style.map((s) => `«${s.match}»`)];
      return `- attempt ${i + 1} retried: ${problems.join(', ') || 'no problems listed'}`;
    }),
  ];
  if (steps.length) out.push('', ...steps);

  if (t.messages.length) {
    out.push('', '**Agent**');
    t.messages.forEach((m, i) => {
      if (i > 0) out.push('>');
      const label = m.kind === 'reply' ? '' : `*${m.kind}:* `;
      const images = m.imageUrls?.length ? ` [${m.imageUrls.length} image(s)]` : '';
      out.push(...quote(`${label}${m.text}${images}`));
    });
  }
  // Hybrid mode: the reply is held for the team's approval. Its card is what the team reads; nothing reached the contact.
  if (t.held) {
    out.push('', `*Held for the team's approval${t.held.round > 0 ? ` (variant ${t.held.round + 1})` : ''}: nothing sent.*`, '', 'The card:', '```', t.held.card, '```');
  }
  // The silent check (stage 3f): the turn that asked the team sends nothing. What the model wrote anyway is shown, so
  // a reader sees whether it followed «write nothing»; it never reached the contact.
  if (t.status === 'silent' && t.silentReason === 'waiting_for_team') {
    out.push('', "*Nothing sent: waiting for the team's answer.*");
    const held = t.attempts.at(-1)?.text?.trim();
    if (held) out.push('', 'Written but not sent:', ...quote(held));
  }

  const facts: string[] = [];
  if (t.handoff) facts.push(`**Handoff:** ${t.handoff.reason}${t.handoff.summaryForManager ? ` — ${t.handoff.summaryForManager}` : ''}`);
  if (t.draft) {
    const items = t.draft.items.map((i) => `${i.title} (${[i.color, i.size].filter(Boolean).join(', ')}) ×${i.quantity}`);
    const missing = t.draft.missingFields.length ? `missing: ${t.draft.missingFields.join(', ')}` : 'complete';
    facts.push(`**Draft:** ${t.draft.status} — ${items.join('; ') || 'no items'} — ${missing}`);
  }
  if (t.orderPlaced) facts.push(`**Order placed**${t.paymentDetailsSent ? ', payment details sent' : ''}`);
  if (t.lead) {
    const contact = [t.lead.contact.telegram, t.lead.contact.phone, t.lead.contact.instagramOk && 'Instagram'].filter(Boolean);
    const answers = Object.entries(t.lead.answers).map(([k, v]) => `${k}=${show(v, 60)}`);
    facts.push(
      `**Brief:** ${t.lead.status}, ${t.lead.kind ?? 'kind?'} — ${t.lead.services.join(', ') || 'no service'} — ` +
        `${answers.join('; ') || 'no answers'} — contact ${contact.join(', ') || 'none'}`,
    );
  }
  for (const item of t.shortlist) {
    facts.push(`Offered: ${item.title} [${describeLook(item.attributes, { withColour: true }) ?? 'no look yet'}] (${item.via})`);
  }
  if (t.relayed?.length) facts.push(`**Passed on the team's answer:** ${t.relayed.map((n) => `№${n}`).join(', ')}`);
  if (facts.length) out.push('', ...facts.map((f) => `${f}  `));
  if (t.leadCard) out.push('', 'Team card:', '```', t.leadCard, '```');
  if (t.leadUpdate) out.push('', 'Team update:', '```', t.leadUpdate, '```');
  if (t.teamQuestion) out.push('', 'Question to the team (recorded, not sent):', '```', t.teamQuestion.text, '```');
  if (t.teamNotice) out.push('', 'Message to the team (recorded, not sent):', '```', t.teamNotice.text, '```');

  if (t.lookFor.length) out.push('', '**Look for**', ...t.lookFor.map((n) => `- ${n}`));
  const flags = flagsOf(t);
  if (flags.length) out.push('', ...flags.map((a) => `${flagLine(a)}  `));
  return out;
}

/**
 * The run as something to read: every scenario's turns with what decided them, the tools, the replies, the lead card,
 * what to look for and any flag. Runs are judged by reading this, not by counting checks.
 */
export function renderTranscript(runs: ScenarioRunLog[], meta: { label: string; startedAt: string }): string {
  const turns = runs.flatMap((r) => r.turns);
  const flagged = runs.filter(isFlagged);
  const tokens = turns.reduce(
    (sum, t) => ({
      input: sum.input + (t.usage?.inputTokens ?? 0),
      cached: sum.cached + (t.usage?.cachedInputTokens ?? 0),
      output: sum.output + (t.usage?.outputTokens ?? 0),
    }),
    { input: 0, cached: 0, output: 0 },
  );
  const models = [...new Set(turns.map((t) => t.model).filter(Boolean))];

  const out: string[] = [
    `# Simulator run: ${meta.label}`,
    '',
    `${meta.startedAt} · ${runs.length} scenario(s), ${turns.length} turn(s) · ${flagged.length} flagged · ` +
      `${models.join(', ') || 'no model call'} · tokens in ${tokens.input} (cached ${tokens.cached}) / out ${tokens.output}`,
    '',
    'A flag (⚑) is a fact that differs from what the scenario expected: silent or answered, the rule that decided, a ' +
      'handoff, a tool, the lead, the order. It shows where to look first; it is not a verdict. The replies are judged ' +
      'by reading them.',
  ];
  if (flagged.length) {
    out.push('', '**Flagged**');
    for (const run of flagged) {
      const where = run.turns
        .filter((t) => flagsOf(t).length > 0)
        .map((t) => `turn ${t.turnIndex + 1} (${flagsOf(t).map((a) => a.field).join(', ')})`);
      out.push(`- ${run.scenario}: ${where.join('; ')}`);
    }
  }
  for (const run of runs) {
    out.push('', '---', '', `## ${run.scenario}`, '', `**${run.name}**`);
    if (run.description) out.push('', run.description);
    if (run.expectedFailure) out.push('', `Known issue: ${run.expectedFailure}`);
    if (run.background) out.push(...renderBackground(run.background));
    for (const turn of run.turns) out.push(...renderTurn(turn));
  }
  return `${out.join('\n')}\n`;
}
