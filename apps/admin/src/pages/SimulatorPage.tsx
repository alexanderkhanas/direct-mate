import { useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Zap, Play, PlayCircle, Upload, ChevronDown, ChevronRight, CheckCircle2, Loader2, MessageSquare, Image, AlertTriangle } from '../components/icons';
import { api } from '../lib/api';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { LoadingState } from '../components/ui/Spinner';
import { EmptyState } from '../components/ui/EmptyState';
import { cn } from '../lib/cn';
import { useT } from '../i18n';
import { isSuperadmin } from '../lib/auth';
import LiveDmConsole from './LiveDmConsole';

// --- Types -----------------------------------------------------------
//
// The turn log the v2 agent's simulator writes (`ScenarioTurnLog` in apps/api/src/modules/testing/scenario-runner.service.ts):
// the same shape from «Run» here and from a CLI run's JSON uploaded. Read like the CLI's transcript
// (scenario-transcript.ts): what came in, what decided the turn, the tools, what went out, the facts, what to look for.

interface AssertionResult {
  field: string;
  pass: boolean;
  expected: unknown;
  actual: unknown;
  message?: string;
}

interface OutgoingMessage {
  /** `reply`, `welcome`, `service_details` («що входить»), `handoff_announce`, `payment_details`. */
  kind: string;
  text: string;
  imageUrls?: string[];
}

interface TurnLog {
  turnIndex: number;
  /** A burst of messages is an array (one turn). */
  message: string | string[];
  mediaReference?: { mediaId: string; type: string };
  advanceHours?: number;
  status?: string;
  messages?: OutgoingMessage[];
  handoff?: { reason: string; summaryForManager: string | null } | null;
  toolCalls?: Array<{ attempt: number; toolName: string; input: unknown }>;
  attempts?: Array<{ text: string; grounding?: Array<{ kind: string; value: string }>; style?: Array<{ match?: string }> }>;
  /** A shop's order draft after the turn. */
  draft?: {
    status: string;
    items: Array<{ title: string; color: string | null; size: string | null; quantity: number }>;
    missingFields: string[];
  } | null;
  orderPlaced?: boolean;
  paymentDetailsSent?: boolean;
  silentReason?: string;
  engagement?: { rule: string; verdict?: string };
  lead?: {
    status: string;
    kind: string | null;
    services: string[];
    answers: Record<string, string>;
    contact: { telegram: string | null; phone: string | null; instagramOk?: boolean };
  } | null;
  leadCard?: string;
  leadUpdate?: string;
  teamQuestion?: { number: number; question: string; text: string };
  teamNotice?: { note: string; text: string };
  team?: { message: string; reply: string; action: string; followUp: boolean };
  relayed?: number[];
  held?: { round: number; card: string };
  review?: { feedback?: string; reply?: string; approved?: boolean };
  secondContact?: boolean;
  followUp?: string;
  shortlist?: Array<{ title: string; via?: string }>;
  durationMs?: number;
  /** The facts the turn expected, checked: one that doesn't match is a flag, where to look first, not a verdict. */
  assertions?: AssertionResult[];
  /** What to look for when reading the turn: the scenario's note and wording, in plain words. */
  lookFor?: string[];
  /** The classifier engine's log (before the v2 agent): an old file's reply, shown as one message. */
  replyText?: string | null;
}

interface Scenario {
  key: string;
  name: string;
  description: string;
  tenantId: string;
  turnCount: number;
}

interface ScenarioResult {
  scenarioKey: string;
  name: string;
  turns: TurnLog[];
}

// --- Helpers ---------------------------------------------------------

function turnFlags(turn: TurnLog): AssertionResult[] {
  return (turn.assertions ?? []).filter((a) => !a.pass);
}

/** How many facts differ from what the scenario expected. Runs are judged by reading them; a flag says where to look. */
function scenarioFlags(result: ScenarioResult): number {
  return result.turns.reduce((sum, turn) => sum + turnFlags(turn).length, 0);
}

function show(value: unknown, max: number): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** What the agent sent besides its reply, labelled. */
const KIND_LABEL: Record<string, string> = {
  welcome: 'simulator.kind_welcome',
  service_details: 'simulator.kind_service_details',
  handoff_announce: 'simulator.kind_handoff_announce',
  payment_details: 'simulator.kind_payment_details',
};

function statusText(turn: TurnLog, t: ReturnType<typeof useT>['t']): string | null {
  switch (turn.status) {
    case 'replied':
      return t('simulator.status_replied');
    case 'silent':
      return t('simulator.status_silent', { reason: turn.silentReason ?? '—' });
    case 'handed_off':
      return t('simulator.status_handed_off', { reason: turn.handoff?.reason ?? '—' });
    case 'drafted':
      return t('simulator.status_drafted');
    case 'skipped':
      return t('simulator.status_skipped');
    default:
      return turn.status ?? null;
  }
}

// --- Pieces of a turn ------------------------------------------------

function Pre({ label, text }: { label: string; text: string }) {
  return (
    <div className="text-[11px]">
      <p className="text-gray-400 mb-0.5">{label}</p>
      <pre className="p-2.5 rounded-lg bg-gray-50 border border-gray-100 text-gray-700 whitespace-pre-wrap break-words font-sans">{text}</pre>
    </div>
  );
}

/** What came in: the contact's words, the team's turn in Telegram, or the reminders check. */
function Inbound({ turn }: { turn: TurnLog }) {
  const { t } = useT();
  const chips = [
    turn.secondContact && t('simulator.second_contact'),
    turn.advanceHours && t('simulator.hours_later', { h: turn.advanceHours }),
    turn.mediaReference && `[${turn.mediaReference.type}]`,
  ].filter(Boolean) as string[];

  let body: React.ReactNode;
  if (turn.team) {
    body = (
      <>
        <p className="text-[10px] text-gray-400 mb-0.5">{t('simulator.team_telegram')}</p>
        <div className="bg-sky-50 text-sky-900 border border-sky-100 px-3.5 py-2.5 rounded-2xl rounded-bl-sm text-sm whitespace-pre-wrap">
          {turn.team.message}
        </div>
        <p className="text-[10px] text-gray-400 mt-1.5 mb-0.5">{t('simulator.bot_telegram')} · {turn.team.action}</p>
        <div className="bg-white border border-gray-200 text-gray-700 px-3 py-2 rounded-xl text-xs whitespace-pre-wrap">{turn.team.reply}</div>
      </>
    );
  } else if (turn.review) {
    body = turn.review.approved ? (
      <div className="inline-flex px-3 py-1.5 rounded-full bg-sky-50 text-sky-900 border border-sky-100 text-xs">{t('simulator.team_approved')}</div>
    ) : (
      <>
        <p className="text-[10px] text-gray-400 mb-0.5">{t('simulator.team_telegram')}</p>
        <div className="bg-sky-50 text-sky-900 border border-sky-100 px-3.5 py-2.5 rounded-2xl rounded-bl-sm text-sm whitespace-pre-wrap">
          {turn.review.feedback}
        </div>
        {turn.review.reply && (
          <>
            <p className="text-[10px] text-gray-400 mt-1.5 mb-0.5">{t('simulator.bot_telegram')}</p>
            <div className="bg-white border border-gray-200 text-gray-700 px-3 py-2 rounded-xl text-xs whitespace-pre-wrap">{turn.review.reply}</div>
          </>
        )}
      </>
    );
  } else if (turn.followUp) {
    body = (
      <div className="inline-flex px-3 py-1.5 rounded-full bg-gray-50 text-gray-600 border border-dashed border-gray-300 text-xs">
        {t('simulator.reminder', { result: turn.followUp })}
      </div>
    );
  } else {
    const text = Array.isArray(turn.message) ? turn.message.join('\n') : turn.message;
    body = (
      <>
        <p className="text-[10px] text-gray-400 mb-0.5">{t('simulator.customer')}</p>
        <div className="bg-gray-100 text-gray-900 px-3.5 py-2.5 rounded-2xl rounded-bl-sm text-sm leading-relaxed whitespace-pre-wrap">{text}</div>
      </>
    );
  }

  return (
    <div className="flex justify-start">
      <div className="max-w-[75%]">
        {body}
        {chips.length > 0 && (
          <div className="flex gap-1 mt-1 flex-wrap">
            {chips.map((c) => (
              <span key={c} className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-50 text-purple-700 border border-purple-200">
                {c}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** What decided the turn and how it ended, then the tools it called (their input on a click) and any rewrite. */
function TurnMeta({ turn }: { turn: TurnLog }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const calls = turn.toolCalls ?? [];
  const attempts = turn.attempts ?? [];
  const retried = attempts.length > 1;
  const decided = turn.engagement
    ? t('simulator.decided_by', { rule: `${turn.engagement.rule}${turn.engagement.verdict ? ` (${turn.engagement.verdict})` : ''}` })
    : null;
  const line = [decided, statusText(turn, t), turn.durationMs != null && `${(turn.durationMs / 1000).toFixed(1)} s`].filter(Boolean).join(' · ');
  const rewrites = attempts.slice(0, -1).map((a, i) => {
    const problems = [...(a.grounding ?? []).map((g) => `${g.kind} «${g.value}»`), ...(a.style ?? []).map((s) => `«${s.match ?? '?'}»`)];
    return t('simulator.retried', { n: i + 1, problems: problems.join(', ') || '—' });
  });

  if (!line && calls.length === 0 && rewrites.length === 0) return null;
  return (
    <div className="text-[11px] text-gray-500 space-y-1">
      {line && <p className="italic">{line}</p>}
      {calls.length > 0 && (
        <div>
          <button onClick={() => setOpen((v) => !v)} className="inline-flex items-center gap-1 flex-wrap text-left hover:text-gray-800">
            {open ? <ChevronDown className="h-2.5 w-2.5" /> : <ChevronRight className="h-2.5 w-2.5" />}
            <span>{t('simulator.tools')}:</span>
            {calls.map((c, i) => (
              <span key={i} className="px-1.5 py-0.5 rounded bg-gray-100 font-mono text-gray-700">
                {retried ? `[${c.attempt}] ` : ''}
                {c.toolName}
              </span>
            ))}
          </button>
          {open && (
            <div className="mt-1 p-2.5 rounded-lg bg-gray-50 border border-gray-100 space-y-1">
              {calls.map((c, i) => (
                <div key={i} className="font-mono break-all">
                  <span className="text-gray-700">{c.toolName}</span> <span className="text-gray-500">{show(c.input, 600)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {rewrites.map((r) => (
        <p key={r} className="text-amber-700">
          {r}
        </p>
      ))}
    </div>
  );
}

/** What went out (or would have, held for the team), and why nothing did when nothing did. */
function Outbound({ turn }: { turn: TurnLog }) {
  const { t } = useT();
  const messages = turn.messages ?? (turn.replyText ? [{ kind: 'reply', text: turn.replyText }] : []);
  const attempts = turn.attempts ?? [];
  const written = attempts[attempts.length - 1]?.text?.trim();
  const waiting = turn.status === 'silent' && turn.silentReason === 'waiting_for_team';

  return (
    <>
      {messages.map((m, i) => (
        <div key={i} className="flex justify-end">
          <div className="max-w-[75%]">
            <p className="text-[10px] text-gray-400 text-right mb-0.5">
              {t('simulator.bot')}
              {KIND_LABEL[m.kind] ? ` · ${t(KIND_LABEL[m.kind])}` : ''}
            </p>
            <div
              className={cn(
                'px-3.5 py-2.5 rounded-2xl rounded-br-sm text-sm leading-relaxed whitespace-pre-wrap',
                m.kind === 'reply' ? 'bg-gray-900 text-white' : 'bg-gray-700 text-gray-100',
              )}
            >
              {m.text}
            </div>
            {m.imageUrls && m.imageUrls.length > 0 && (
              <div className="flex justify-end mt-1">
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-100 text-gray-600">
                  <Image className="h-2.5 w-2.5" />
                  {t('simulator.images', { n: m.imageUrls.length })}
                </span>
              </div>
            )}
          </div>
        </div>
      ))}

      {turn.held && (
        <div className="ml-auto max-w-[75%] space-y-1">
          <p className="text-[11px] text-sky-800">{t('simulator.held', { n: turn.held.round + 1 })}</p>
          <Pre label={t('simulator.card')} text={turn.held.card} />
        </div>
      )}

      {waiting && (
        <div className="ml-auto max-w-[75%] space-y-1">
          <div className="px-3.5 py-2 rounded-2xl rounded-br-sm text-sm text-gray-500 border border-dashed border-gray-300">{t('simulator.waiting_team')}</div>
          {written && <Pre label={t('simulator.written_not_sent')} text={written} />}
        </div>
      )}

      {messages.length === 0 && !turn.held && !waiting && (turn.status === 'silent' || turn.status === 'handed_off') && (
        <div className="flex justify-end">
          <div className="max-w-[75%] px-3.5 py-2 rounded-2xl rounded-br-sm text-sm text-gray-500 border border-dashed border-gray-300">
            {statusText(turn, t)}
          </div>
        </div>
      )}
    </>
  );
}

/** The facts after the turn: a handoff, the brief, an order, and what the team would get in Telegram. */
function Facts({ turn }: { turn: TurnLog }) {
  const { t } = useT();
  const lines: string[] = [];
  if (turn.handoff) lines.push(`${t('simulator.handoff')}: ${turn.handoff.reason}${turn.handoff.summaryForManager ? ` — ${turn.handoff.summaryForManager}` : ''}`);
  if (turn.lead) {
    const contact = [turn.lead.contact.telegram, turn.lead.contact.phone, turn.lead.contact.instagramOk && 'Instagram'].filter(Boolean);
    const answers = Object.entries(turn.lead.answers ?? {}).map(([k, v]) => `${k}=${show(v, 60)}`);
    lines.push(
      `${t('simulator.brief')}: ${turn.lead.status}, ${turn.lead.kind ?? '?'} — ${turn.lead.services.join(', ') || '—'} — ` +
        `${answers.join('; ') || '—'} — ${contact.join(', ') || t('simulator.no_contact')}`,
    );
  }
  if (turn.draft) {
    const items = turn.draft.items.map((i) => `${i.title} (${[i.color, i.size].filter(Boolean).join(', ')}) ×${i.quantity}`);
    lines.push(`${t('simulator.order_draft')}: ${turn.draft.status} — ${items.join('; ') || '—'} — ${turn.draft.missingFields.join(', ') || '✓'}`);
  }
  if (turn.orderPlaced) lines.push(`${t('simulator.order_placed')}${turn.paymentDetailsSent ? `, ${t('simulator.payment_sent')}` : ''}`);
  for (const item of turn.shortlist ?? []) lines.push(`${t('simulator.offered')}: ${item.title}${item.via ? ` (${item.via})` : ''}`);
  if (turn.relayed?.length) lines.push(t('simulator.relayed', { numbers: turn.relayed.map((n) => `№${n}`).join(', ') }));

  const blocks = [
    turn.leadCard && { label: t('simulator.lead_card'), text: turn.leadCard },
    turn.leadUpdate && { label: t('simulator.lead_update'), text: turn.leadUpdate },
    turn.teamQuestion && { label: t('simulator.team_question'), text: turn.teamQuestion.text },
    turn.teamNotice && { label: t('simulator.team_notice'), text: turn.teamNotice.text },
  ].filter(Boolean) as Array<{ label: string; text: string }>;

  if (lines.length === 0 && blocks.length === 0) return null;
  return (
    <div className="ml-auto max-w-[75%] space-y-1.5">
      {lines.length > 0 && (
        <div className="p-2.5 rounded-lg bg-gray-50 border border-gray-100 text-[11px] text-gray-700 space-y-0.5">
          {lines.map((l) => (
            <p key={l} className="break-words">
              {l}
            </p>
          ))}
        </div>
      )}
      {blocks.map((b) => (
        <Pre key={b.label} label={b.label} text={b.text} />
      ))}
    </div>
  );
}

// --- What to look for, and flags ------------------------------------

function ReviewPanel({ turn }: { turn: TurnLog }) {
  const { t } = useT();
  const notes = turn.lookFor ?? [];
  const flags = turnFlags(turn);

  if (notes.length === 0 && flags.length === 0) return null;

  const formatValue = (v: unknown): string => {
    if (v === null || v === undefined) return String(v);
    if (typeof v === 'string') return v.length > 80 ? v.slice(0, 77) + '...' : v;
    return JSON.stringify(v);
  };

  return (
    <div className="ml-auto max-w-[75%] space-y-1.5">
      {notes.length > 0 && (
        <div className="p-2.5 rounded-lg bg-gray-50 border border-gray-100 text-[11px]">
          <p className="font-medium text-gray-500 mb-1">{t('simulator.look_for')}</p>
          <ul className="list-disc pl-4 space-y-0.5 text-gray-700">
            {notes.map((note, i) => (
              <li key={i}>{note}</li>
            ))}
          </ul>
        </div>
      )}
      {flags.length > 0 && (
        <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] space-y-2">
          {flags.map((f, i) => (
            <div key={i} className="space-y-0.5">
              <div className="inline-flex items-center gap-1 font-mono font-medium text-amber-800">
                <AlertTriangle className="h-2.5 w-2.5" />
                {f.field}
              </div>
              <div className="flex items-start gap-2">
                <span className="text-gray-400 w-16 shrink-0">{t('simulator.expected')}</span>
                <span className="font-mono text-gray-700 break-all">{formatValue(f.expected)}</span>
              </div>
              <div className="flex items-start gap-2">
                <span className="text-gray-400 w-16 shrink-0">{t('simulator.actual')}</span>
                <span className="font-mono text-amber-800 break-all">{formatValue(f.actual)}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// --- Turn view -------------------------------------------------------

function TurnView({ turn }: { turn: TurnLog }) {
  return (
    <div className="space-y-2">
      <Inbound turn={turn} />
      <TurnMeta turn={turn} />
      <Outbound turn={turn} />
      <Facts turn={turn} />
      <ReviewPanel turn={turn} />
    </div>
  );
}

// --- Single scenario result ------------------------------------------

function ScenarioResultView({ result }: { result: ScenarioResult }) {
  const { t } = useT();

  return (
    <Card padding={false} className="overflow-hidden">
      <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-gray-400" />
          <p className="text-sm font-medium text-gray-900">{result.name}</p>
        </div>
        <span className="text-xs text-gray-400">
          {result.turns.length} {t('simulator.turns')}
        </span>
      </div>
      <div className="p-4 space-y-4 max-h-[600px] overflow-y-auto">
        {result.turns.map((turn) => (
          <TurnView key={turn.turnIndex} turn={turn} />
        ))}
      </div>
    </Card>
  );
}

// --- Run All result card (expandable) --------------------------------

function RunAllScenarioCard({ result }: { result: ScenarioResult }) {
  const { t } = useT();
  const [expanded, setExpanded] = useState(false);
  const flags = scenarioFlags(result);

  return (
    <div className="border border-gray-200 rounded-lg overflow-hidden">
      <button
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-3 p-3 text-left hover:bg-gray-50 transition-colors"
      >
        {expanded ? (
          <ChevronDown className="h-4 w-4 text-gray-400 shrink-0" />
        ) : (
          <ChevronRight className="h-4 w-4 text-gray-400 shrink-0" />
        )}
        {flags === 0 ? (
          <CheckCircle2 className="h-4 w-4 text-gray-300 shrink-0" />
        ) : (
          <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
        )}
        <span className="text-sm font-medium text-gray-900 flex-1 truncate">
          {result.name}
        </span>
        <span className="text-xs text-gray-400 shrink-0">
          {result.turns.length} {t('simulator.turns')}
        </span>
        {flags > 0 && (
          <span className="text-xs font-medium text-amber-700 shrink-0">
            {t('simulator.flags_label')}: {flags}
          </span>
        )}
      </button>

      {expanded && (
        <div className="border-t border-gray-100 p-4 space-y-4 bg-white">
          {result.turns.map((turn) => (
            <TurnView key={turn.turnIndex} turn={turn} />
          ))}
        </div>
      )}
    </div>
  );
}

// --- Main page -------------------------------------------------------

export default function SimulatorPage() {
  const { t } = useT();
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [singleResult, setSingleResult] = useState<ScenarioResult | null>(null);
  const [allResults, setAllResults] = useState<ScenarioResult[] | null>(null);
  const [mode, setMode] = useState<'single' | 'all' | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Normalize uploaded scenarios — the simulator JSON output uses `scenario`
  // as the top-level key, while the live runner uses `scenarioKey`. Map both.
  const normalizeScenario = (raw: any): ScenarioResult => ({
    scenarioKey: raw.scenarioKey ?? raw.scenario ?? raw.name ?? 'unknown',
    name: raw.name ?? raw.scenarioKey ?? raw.scenario ?? 'Unnamed scenario',
    turns: Array.isArray(raw.turns) ? raw.turns : [],
  });

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // reset the input so selecting the same file again still fires onChange
    if (e.target) e.target.value = '';
    if (!file) return;

    setUploadError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const rawList = Array.isArray(parsed) ? parsed : [parsed];
      const normalized = rawList.map(normalizeScenario).filter((s) => s.turns.length > 0);
      if (normalized.length === 0) {
        setUploadError(t('simulator.upload_empty'));
        return;
      }
      setAllResults(normalized);
      setSingleResult(null);
      setMode('all');
    } catch (err) {
      setUploadError((err as Error).message || t('simulator.upload_invalid'));
    }
  };

  // Fetch scenario list
  const { data: scenarios, isLoading: scenariosLoading } = useQuery<Scenario[]>({
    queryKey: ['simulator-scenarios'],
    queryFn: () => api.get('/testing/simulator/scenarios').then((r) => r.data),
  });

  // Run single scenario
  const runSingle = useMutation({
    mutationFn: (scenarioKey: string) =>
      api.post('/testing/simulator/run', { scenarioKey }).then((r) => r.data as ScenarioResult),
    onSuccess: (data) => {
      setSingleResult(data);
      setAllResults(null);
      setMode('single');
    },
  });

  // Run all scenarios
  const runAll = useMutation({
    mutationFn: () =>
      api.post('/testing/simulator/run-all').then((r) => r.data as ScenarioResult[]),
    onSuccess: (data) => {
      setAllResults(data);
      setSingleResult(null);
      setMode('all');
    },
  });

  const isRunning = runSingle.isPending || runAll.isPending;

  // Run All summary
  const flaggedCount = allResults?.filter((r) => scenarioFlags(r) > 0).length ?? 0;
  const totalCount = allResults?.length ?? 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-semibold text-gray-900 flex items-center gap-2">
          <Zap className="h-6 w-6" />
          {t('simulator.title')}
        </h1>
        <p className="text-sm text-gray-500 mt-1">{t('simulator.subtitle')}</p>
      </div>

      {/* Live Instagram DM console — superadmin only */}
      {isSuperadmin() && <LiveDmConsole />}

      {/* Controls */}
      <Card>
        <div className="flex items-end gap-3">
          {/* Scenario selector */}
          <div className="flex-1 max-w-md">
            <label className="text-sm font-medium text-gray-700 block mb-1">
              {t('simulator.select_scenario')}
            </label>
            {scenariosLoading ? (
              <div className="text-xs text-gray-400">{t('common.loading')}</div>
            ) : (
              <select
                value={selectedKey}
                onChange={(e) => setSelectedKey(e.target.value)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-gray-900 focus:border-transparent"
              >
                <option value="">{t('simulator.select_scenario')}</option>
                {scenarios?.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.name} ({s.turnCount} {t('simulator.turns')})
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Buttons */}
          <Button
            onClick={() => selectedKey && runSingle.mutate(selectedKey)}
            disabled={!selectedKey || isRunning}
            loading={runSingle.isPending}
          >
            <Play className="h-4 w-4" />
            {t('simulator.run')}
          </Button>
          <Button
            variant="secondary"
            onClick={() => runAll.mutate()}
            disabled={isRunning}
            loading={runAll.isPending}
          >
            <PlayCircle className="h-4 w-4" />
            {t('simulator.run_all')}
          </Button>
          <Button
            variant="ghost"
            onClick={() => fileInputRef.current?.click()}
            disabled={isRunning}
          >
            <Upload className="h-4 w-4" />
            {t('simulator.upload_json')}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={handleUpload}
          />
        </div>
        {uploadError && (
          <div className="mt-3 p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
            {uploadError}
          </div>
        )}
      </Card>

      {/* Loading state */}
      {isRunning && (
        <Card>
          <div className="flex items-center justify-center py-12 gap-3 text-gray-400">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span className="text-sm">{t('simulator.running')}</span>
          </div>
        </Card>
      )}

      {/* Error state */}
      {(runSingle.isError || runAll.isError) && (
        <Card>
          <div className="p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
            {runSingle.error?.message || runAll.error?.message || 'An error occurred'}
          </div>
        </Card>
      )}

      {/* Empty state */}
      {!isRunning && !singleResult && !allResults && (
        <Card>
          <EmptyState
            icon={MessageSquare}
            title={t('simulator.no_results')}
          />
        </Card>
      )}

      {/* Single scenario result */}
      {mode === 'single' && singleResult && !isRunning && (
        <ScenarioResultView result={singleResult} />
      )}

      {/* Run All results */}
      {mode === 'all' && allResults && !isRunning && (
        <div className="space-y-4">
          {/* Summary */}
          <Card className="flex items-center gap-4">
            <MessageSquare className="h-5 w-5 text-gray-400" />
            <div className="flex-1">
              <p className="text-sm font-medium text-gray-900">
                {t('simulator.scenarios_count')}: {totalCount}
                {' · '}
                <span className={cn(flaggedCount > 0 ? 'text-amber-700' : 'text-gray-500')}>
                  {t('simulator.flagged_count')}: {flaggedCount}
                </span>
              </p>
              <p className="text-xs text-gray-500 mt-0.5">{t('simulator.flags_hint')}</p>
            </div>
          </Card>

          {/* Scenario list */}
          <div className="space-y-2">
            {allResults.map((result) => (
              <RunAllScenarioCard key={result.scenarioKey} result={result} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
