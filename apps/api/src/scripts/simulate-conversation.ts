#!/usr/bin/env ts-node
/**
 * Conversation simulator — runs scenarios through the same turn runner real
 * messages use (v2 agent), in demo mode, without Instagram. Orders are really
 * placed and payment details really claimed in the local DB.
 *
 * Each run writes a JSON log and a transcript to read (the same name, .md).
 * Runs are judged by reading them: the agent words every reply its own way.
 * A scenario's facts (silent or answered, the rule that decided, a handoff, a
 * tool, the lead, the order) are checked, and one that doesn't match is a
 * flag (⚑), where to look first. Its wording fields are shown as notes, not
 * checked. The exit code is 0 unless the run itself crashes.
 *
 * Usage:
 *   npm run simulate -- --scenario demo_altamen_shirt_measurements_order
 *   npm run simulate -- --tenant demo-altamen
 *   npm run simulate -- --tenant demo-altamen --message "Привіт || а чорна є?"
 *   npm run simulate -- --tenant demo-altamen --image photos/delivery-details.png --message "ось дані"
 *       (--image: a file under test-assets/ or a URL, sent as a photo before the first message)
 *   npm run simulate -- --all --out agent-run.json
 *   npm run simulate -- --list
 *   ... --model gpt-5.4          run every turn on another model
 *   ... --catalog-prompt overview  categories only instead of the product list (cost comparison)
 *   npm run simulate -- --scenarios src/scripts/scenarios/private/<store>.ts [--list | --scenario <key>]
 *       (a pack kept outside the repo, e.g. a real store's, run against a local copy of its settings:
 *        scripts/sync-tenant-settings-from-prod.sh <slug> first. The file exports SCENARIOS or a default map.)
 *
 * Costs real model calls. Scenarios written for the classifier engine still
 * run: their route-only checks are dropped and listed per turn (see
 * modules/testing/scenario-assertions.ts).
 */

import 'reflect-metadata';
import './no-background-workers';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { AppModule } from '../app.module';
import {
  ScenarioIdentity,
  ScenarioRunner,
  ScenarioTurnLog,
  TenantNotFoundError,
} from '../modules/testing/scenario-runner.service';
import { deepMerge } from '../common/deep-merge';
import { describeLook } from '../modules/catalog/attributes/product-attributes';
import { flagLine, flagsOf, isFlagged, renderTranscript, ScenarioRunLog } from '../modules/testing/scenario-transcript';
import { SCENARIOS, SimulatorScenario } from './scenarios';

// ─── Colors ──────────────────────────────────────────────────────

const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
  bgRed: '\x1b[41m',
  bgGreen: '\x1b[42m',
  white: '\x1b[37m',
};

// ─── Constants ───────────────────────────────────────────────────

const IDENTITY: ScenarioIdentity = {
  externalUserId: 'sim-customer-001',
  channel: 'instagram',
  channelAccountId: 'sim-channel',
};

// ─── flow_config override safety (SIMULATOR-ONLY) ────────────────
//
// `flowConfigOverride` mutates a REAL store_configs row for the duration of a
// scenario. If the process dies before the restore runs, the tenant is left
// permanently misconfigured and nothing detects it: demo-women-clothes sat with
// preQualify disabled (and preQualify.fields / .prompt deleted outright by the
// shallow merge) until a config audit turned it up, and the only symptom was a
// handful of scenarios failing in ways that looked like classifier noise.
//
// A `finally` block cannot fix this — SIGKILL, an OOM kill and a hard crash all
// skip it. So recovery must not depend on the dying process: the pre-mutation
// value is written to disk FIRST, and the next simulator boot replays any
// backup it finds. Everything here is confined to this script; no engine or
// production code path knows about flow_config overrides.

const FLOW_CONFIG_BACKUP_DIR = path.join(process.cwd(), '.simulator-backups');

const backupPathFor = (tenantId: string): string =>
  path.join(FLOW_CONFIG_BACKUP_DIR, `flow-config-${tenantId}.json`);

function writeFlowConfigBackup(
  tenantId: string,
  original: Record<string, unknown>,
): void {
  fs.mkdirSync(FLOW_CONFIG_BACKUP_DIR, { recursive: true });
  // Write-then-rename so a crash mid-write can't leave a truncated backup that
  // would then be replayed as if it were the real config.
  const tmp = `${backupPathFor(tenantId)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ tenantId, flowConfig: original }, null, 2));
  fs.renameSync(tmp, backupPathFor(tenantId));
}

function clearFlowConfigBackup(tenantId: string): void {
  try {
    fs.unlinkSync(backupPathFor(tenantId));
  } catch {
    /* already gone — nothing to do */
  }
}

/**
 * Self-heal. Runs before any scenario: if a previous run died holding an
 * override, its backup is still on disk — replay it and clear it. Idempotent,
 * so a clean run is a no-op.
 */
async function restoreLeakedFlowConfigs(dataSource: DataSource): Promise<void> {
  if (!fs.existsSync(FLOW_CONFIG_BACKUP_DIR)) return;
  const files = fs
    .readdirSync(FLOW_CONFIG_BACKUP_DIR)
    .filter((f) => f.startsWith('flow-config-') && f.endsWith('.json'));
  if (files.length === 0) return;

  for (const file of files) {
    const full = path.join(FLOW_CONFIG_BACKUP_DIR, file);
    try {
      const { tenantId, flowConfig } = JSON.parse(fs.readFileSync(full, 'utf8'));
      await dataSource.query(
        `UPDATE store_configs SET flow_config = $1 WHERE tenant_id = $2`,
        [JSON.stringify(flowConfig ?? {}), tenantId],
      );
      fs.unlinkSync(full);
      console.log(
        `${c.yellow}⚠ Recovered leaked flow_config override for tenant ${String(tenantId).slice(0, 8)}… ` +
          `(a previous run was killed before it could restore). Config reverted.${c.reset}`,
      );
    } catch (err) {
      console.error(
        `${c.red}Failed to replay flow_config backup ${file}: ${(err as Error).message}${c.reset}`,
      );
    }
  }
}

// ─── CLI args ────────────────────────────────────────────────────

interface CliArgs {
  scenario: string | null;
  list: boolean;
  all: boolean;
  tenant: string | null;
  message: string | null;
  image: string | null;
  out: string | null;
  model: string | null;
  catalogPrompt: 'list' | 'overview' | null;
  /** A file of scenarios to use instead of the registry. */
  scenarios: string | null;
}

function parseArgs(): CliArgs {
  const args = process.argv.slice(2);
  const result: CliArgs = {
    scenario: null,
    list: false,
    all: false,
    tenant: null,
    message: null,
    image: null,
    out: null,
    model: null,
    catalogPrompt: null,
    scenarios: null,
  };
  for (let i = 0; i < args.length; i++) {
    const next = args[i + 1];
    if (args[i] === '--scenario' && next) result.scenario = args[++i];
    else if (args[i] === '--list') result.list = true;
    else if (args[i] === '--all') result.all = true;
    else if (args[i] === '--tenant' && next) result.tenant = args[++i];
    else if (args[i] === '--message' && next) result.message = args[++i];
    else if (args[i] === '--image' && next) result.image = args[++i];
    else if (args[i] === '--out' && next) result.out = args[++i];
    else if (args[i] === '--scenarios' && next) result.scenarios = args[++i];
    else if (args[i] === '--model' && next) result.model = args[++i];
    else if (args[i] === '--catalog-prompt' && next) {
      const mode = args[++i];
      if (mode !== 'list' && mode !== 'overview') throw new Error('--catalog-prompt must be list or overview');
      result.catalogPrompt = mode;
    }
  }
  return result;
}

// ─── Flow config override ────────────────────────────────────────

/** Restores still armed for the scenario in flight; drained on SIGINT/SIGTERM. */
const pendingRestores = new Set<() => Promise<void>>();

/**
 * Deep-merge `scenario.flowConfigOverride` onto the tenant's flow_config and
 * return the restore. The original is backed up to disk first, so a killed
 * run is repaired on the next boot (`restoreLeakedFlowConfigs`).
 */
async function applyFlowConfigOverride(
  dataSource: DataSource,
  scenario: SimulatorScenario,
): Promise<() => Promise<void>> {
  if (!scenario.flowConfigOverride) return async () => {};
  const rows: Array<{ flow_config: Record<string, unknown> | null }> = await dataSource.query(
    `SELECT flow_config FROM store_configs WHERE tenant_id = $1 LIMIT 1`,
    [scenario.tenantId],
  );
  const original = rows[0]?.flow_config ?? {};
  writeFlowConfigBackup(scenario.tenantId, original);
  await dataSource.query(`UPDATE store_configs SET flow_config = $1 WHERE tenant_id = $2`, [
    JSON.stringify(deepMerge(original, scenario.flowConfigOverride)),
    scenario.tenantId,
  ]);
  const restore = async () => {
    await dataSource.query(`UPDATE store_configs SET flow_config = $1 WHERE tenant_id = $2`, [
      JSON.stringify(original),
      scenario.tenantId,
    ]);
    clearFlowConfigBackup(scenario.tenantId);
  };
  pendingRestores.add(restore);
  return async () => {
    pendingRestores.delete(restore);
    await restore();
  };
}

// ─── Printing ────────────────────────────────────────────────────

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function printHeader(scenario: SimulatorScenario): void {
  console.log('');
  console.log(`${c.bold}${c.blue}${'═'.repeat(65)}${c.reset}`);
  console.log(`${c.bold}${c.blue}  ${scenario.name}${c.reset}`);
  console.log(`${c.dim}  ${scenario.description}${c.reset}`);
  if (scenario.expectedFailure) console.log(`${c.yellow}  expected to fail: ${scenario.expectedFailure}${c.reset}`);
  console.log(`${c.bold}${c.blue}${'═'.repeat(65)}${c.reset}`);
}

const KIND_COLOR: Record<string, string> = {
  welcome: c.dim,
  reply: c.green,
  payment_details: c.cyan,
  handoff_announce: c.red,
};

function printTurn(log: ScenarioTurnLog): void {
  const media = log.mediaReference ? ` ${c.magenta}[${log.mediaReference.type}]${c.reset}` : '';
  const later = log.advanceHours ? ` ${c.yellow}[+${log.advanceHours}h]${c.reset}` : '';
  const who =
    log.team || log.review
      ? ` ${c.magenta}[team, Telegram]${c.reset}`
      : log.followUp
        ? ` ${c.magenta}[reminder: ${log.followUp}]${c.reset}`
        : log.secondContact
        ? ` ${c.magenta}[second contact]${c.reset}`
        : '';
  console.log('');
  console.log(`${c.cyan}${'─'.repeat(65)}${c.reset}`);
  console.log(`${c.bold}${c.cyan} Turn ${log.turnIndex + 1}: "${log.message}"${c.reset}${who}${media}${later}`);
  console.log(`${c.cyan}${'─'.repeat(65)}${c.reset}`);
  if (log.team) {
    for (const line of log.team.reply.split('\n')) console.log(`  ${c.dim}bot  │ ${line}${c.reset}`);
    console.log(`  ${c.dim}team answer: ${log.team.action}${log.team.followUp ? ', follow-up turn below' : ', no follow-up turn'}${c.reset}`);
  }

  for (const call of log.toolCalls) {
    console.log(`  ${c.dim}[${call.attempt}]${c.reset} → ${call.toolName}${c.dim}(${truncate(JSON.stringify(call.input), 160)})${c.reset}`);
  }
  log.attempts.slice(0, -1).forEach((a, i) => {
    const problems = [...a.grounding.map((g) => `${g.kind} «${g.value}»`), ...a.style.map((s) => `«${s.match}»`)];
    console.log(`  ${c.yellow}⚠ attempt ${i + 1} retried: ${problems.join(', ')}${c.reset}`);
  });
  if (log.engagement) {
    const verdict = log.engagement.verdict ? ` (screen: ${log.engagement.verdict})` : '';
    console.log(`  ${c.dim}engagement: ${log.engagement.rule}${verdict}${c.reset}`);
  }
  if (log.status === 'silent') console.log(`  ${c.yellow}silent: ${log.silentReason ?? 'no reason'}${c.reset}`);
  else if (log.status === 'drafted') {
    // Hybrid mode: the reply is held for the team's approval; the card is what the team would get.
    console.log(`  ${c.yellow}held for approval${log.held && log.held.round > 0 ? ` (variant ${log.held.round + 1})` : ''}: nothing sent${c.reset}`);
  } else if (log.status !== 'replied' && log.status !== 'handed_off') console.log(`  ${c.red}status: ${log.status}${c.reset}`);
  if (log.review?.reply && !log.review.approved) console.log(`  ${c.dim}bot  │ ${log.review.reply}${c.reset}`);
  if (log.held) {
    for (const line of log.held.card.split('\n')) console.log(`  ${c.dim}card │ ${line}${c.reset}`);
  }

  for (const m of log.messages) {
    const color = KIND_COLOR[m.kind] ?? '';
    const [first, ...more] = m.text.split('\n');
    console.log(`  ${color}${m.kind.padEnd(16)} "${first}"${c.reset}`);
    for (const line of more) console.log(`  ${color}${' '.repeat(17)}"${line}"${c.reset}`);
    if (m.imageUrls?.length) console.log(`  ${c.dim}${' '.repeat(17)}${m.imageUrls.length} image(s)${c.reset}`);
  }
  if (log.handoff) {
    console.log(`  ${c.red}handoff: ${log.handoff.reason}${log.handoff.summaryForManager ? ` — ${log.handoff.summaryForManager}` : ''}${c.reset}`);
  }

  if (log.draft) {
    const items = log.draft.items.map((i) => `${i.title} (${[i.color, i.size].filter(Boolean).join(', ')}) ×${i.quantity}`);
    const missing = log.draft.missingFields.length ? `missing: ${log.draft.missingFields.join(', ')}` : 'complete';
    console.log(`  ${c.yellow}draft: ${log.draft.status} — ${items.join('; ') || 'no items'} — ${missing}${c.reset}`);
  }
  if (log.orderPlaced) console.log(`  ${c.yellow}order placed${log.paymentDetailsSent ? ', payment details sent' : ''}${c.reset}`);
  if (log.lead) {
    const contact = [log.lead.contact.telegram, log.lead.contact.phone, log.lead.contact.instagramOk && 'Instagram'].filter(Boolean);
    const answers = Object.entries(log.lead.answers).map(([k, v]) => `${k}=${truncate(v, 40)}`);
    console.log(
      `  ${c.yellow}brief: ${log.lead.status}, ${log.lead.kind ?? 'kind?'} — ${log.lead.services.join(', ') || 'no service'} — ` +
        `${answers.join('; ') || 'no answers'} — contact ${contact.join(', ') || 'none'}${c.reset}`,
    );
  }
  if (log.leadCard) {
    for (const line of log.leadCard.split('\n')) console.log(`  ${c.dim}card │ ${line}${c.reset}`);
  }
  if (log.leadUpdate) {
    for (const line of log.leadUpdate.split('\n')) console.log(`  ${c.dim}adds │ ${line}${c.reset}`);
  }
  if (log.teamQuestion) {
    for (const line of log.teamQuestion.text.split('\n')) console.log(`  ${c.dim}asks │ ${line}${c.reset}`);
  }
  if (log.teamNotice) {
    for (const line of log.teamNotice.text.split('\n')) console.log(`  ${c.dim}tells│ ${line}${c.reset}`);
  }
  if (log.relayed?.length) console.log(`  ${c.yellow}passed on the team's answer: ${log.relayed.map((n) => `№${n}`).join(', ')}${c.reset}`);
  for (const item of log.shortlist) {
    const look = describeLook(item.attributes, { withColour: true }) ?? 'no look yet';
    console.log(`  ${c.dim}offered: ${item.title} [${look}] (${item.via})${c.reset}`);
  }

  for (const note of log.lookFor) console.log(`  ${c.dim}look for: ${note}${c.reset}`);
  for (const a of flagsOf(log)) console.log(`  ${c.yellow}${flagLine(a)}${c.reset}`);
  if (log.legacyDropped.length) console.log(`  ${c.dim}legacy route checks dropped: ${log.legacyDropped.join(', ')}${c.reset}`);
  if (log.usage) {
    console.log(
      `  ${c.dim}${log.model}, ${log.durationMs}ms, tokens in ${log.usage.inputTokens} (cached ${log.usage.cachedInputTokens}) / out ${log.usage.outputTokens}${c.reset}`,
    );
  }
}

// ─── Main ────────────────────────────────────────────────────────

/**
 * A pack kept outside the repo (`--scenarios`): a module exporting `SCENARIOS` or a default map of scenarios, in the
 * registry's shape. ts-node compiles a .ts one, so it is type-checked like the packs.
 */
function loadScenarioFile(file: string): Record<string, SimulatorScenario> {
  const full = path.resolve(process.cwd(), file);
  if (!fs.existsSync(full)) {
    console.error(`${c.red}No such scenario file: ${full}${c.reset}`);
    process.exit(1);
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const loaded = require(full) as { SCENARIOS?: unknown; default?: unknown };
  const map = (loaded.SCENARIOS ?? loaded.default) as Record<string, SimulatorScenario> | undefined;
  const entries = map && typeof map === 'object' ? Object.entries(map) : [];
  const malformed = entries.filter(([, s]) => !s || typeof s.tenantId !== 'string' || !Array.isArray(s.turns) || s.turns.length === 0);
  if (entries.length === 0 || malformed.length > 0) {
    console.error(
      `${c.red}${file} must export SCENARIOS (or a default) mapping keys to scenarios with a tenantId and turns` +
        `${malformed.length ? `; not one: ${malformed.map(([k]) => k).join(', ')}` : ''}.${c.reset}`,
    );
    process.exit(1);
  }
  return map!;
}

function selectScenarios(args: CliArgs, pool: Record<string, SimulatorScenario>): Array<[string, SimulatorScenario]> | 'ad-hoc' | null {
  if (args.message && !args.tenant) {
    console.error(`${c.red}--message requires --tenant.${c.reset}`);
    process.exit(1);
  }
  if (args.tenant && args.message) return 'ad-hoc';
  if (args.all) return Object.entries(pool);
  if (args.scenario) {
    const s = pool[args.scenario];
    if (!s) {
      console.error(`${c.red}Unknown scenario: "${args.scenario}". Use --list to see available scenarios.${c.reset}`);
      process.exit(1);
    }
    return [[args.scenario, s]];
  }
  if (args.tenant) {
    const matching = Object.entries(pool).filter(([, s]) => s.tenantId === args.tenant);
    if (matching.length === 0) {
      console.error(`${c.red}No scenarios for tenant "${args.tenant}". Pass --message for an ad-hoc run, or --list.${c.reset}`);
      process.exit(1);
    }
    console.log(`${c.dim}Tenant filter: ${args.tenant} → ${matching.length} scenario(s)${c.reset}`);
    return matching;
  }
  // A file's scenarios run whole unless one is picked.
  if (args.scenarios) return Object.entries(pool);
  return null;
}

function printSummary(runs: ScenarioRunLog[]): void {
  const flagged = runs.filter(isFlagged);
  const unflaggedKnown = runs.filter((r) => !isFlagged(r) && r.expectedFailure);
  const turns = runs.flatMap((r) => r.turns);
  const tokens = turns.reduce(
    (sum, t) => ({
      input: sum.input + (t.usage?.inputTokens ?? 0),
      cached: sum.cached + (t.usage?.cachedInputTokens ?? 0),
      output: sum.output + (t.usage?.outputTokens ?? 0),
    }),
    { input: 0, cached: 0, output: 0 },
  );
  const durations = turns.map((t) => t.durationMs).sort((a, b) => a - b);
  const p = (q: number) => durations[Math.min(durations.length - 1, Math.floor(q * durations.length))] ?? 0;

  console.log('');
  console.log(`${c.bold}${'═'.repeat(65)}${c.reset}`);
  console.log(`${c.bold}  Summary${c.reset}`);
  console.log(`${c.bold}${'═'.repeat(65)}${c.reset}`);
  console.log(`  ${runs.length} scenario(s), ${turns.length} turn(s). Judge them by reading the transcript.`);
  console.log(`  ${flagged.length ? c.yellow : c.green}Flagged: ${flagged.length}${c.reset}${c.dim} (a fact that differs from the scenario: look there first)${c.reset}`);
  for (const r of flagged) {
    const tags = [r.flaky && 'flaky', r.expectedFailure && 'known issue'].filter(Boolean);
    console.log(`    ${c.yellow}⚑ ${r.scenario}${tags.length ? ` (${tags.join(', ')})` : ''}${c.reset}`);
  }
  for (const r of unflaggedKnown) {
    console.log(`  ${c.dim}${r.scenario} is marked expectedFailure and has no flag: read it, and drop the mark if it's fixed${c.reset}`);
  }
  console.log(
    `  ${c.dim}Tokens: in ${tokens.input} (cached ${tokens.cached}) / out ${tokens.output} · turn time p50 ${p(0.5)}ms, p95 ${p(0.95)}ms${c.reset}`,
  );
}

async function main(): Promise<void> {
  const args = parseArgs();
  const pool = args.scenarios ? loadScenarioFile(args.scenarios) : SCENARIOS;

  if (args.list) {
    console.log(`\n${c.bold}Available scenarios${args.scenarios ? ` in ${args.scenarios}` : ''}:${c.reset}\n`);
    for (const [key, s] of Object.entries(pool)) {
      console.log(`  ${c.cyan}${key}${c.reset} ${c.dim}(${s.tenantId}, ${s.turns.length} turns)${c.reset}`);
      console.log(`    ${s.name}`);
    }
    return;
  }

  const selection = selectScenarios(args, pool);
  if (!selection) {
    console.log(`Usage: npm run simulate -- --scenario <name> | --all | --list | --tenant <slug> [--message <text> [--image <file|url>]] [--scenarios <file>] [--model <id>] [--catalog-prompt list|overview] [--out <file>]`);
    return;
  }

  console.log(`${c.dim}Bootstrapping NestJS app...${c.reset}`);
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const runner = app.get(ScenarioRunner);
  const dataSource = app.get(DataSource);

  // A killed run may have left a flow_config override behind; repair it first.
  await restoreLeakedFlowConfigs(dataSource);
  let shuttingDown = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (shuttingDown) return;
      shuttingDown = true;
      const pending = [...pendingRestores];
      if (pending.length === 0) process.exit(130);
      console.log(`\n${c.yellow}${signal} — restoring ${pending.length} flow_config override(s) before exit…${c.reset}`);
      Promise.allSettled(pending.map((r) => r())).finally(() => process.exit(130));
    });
  }

  let scenarios: Array<[string, SimulatorScenario]>;
  if (selection === 'ad-hoc') {
    // `||` splits the message into sequential turns.
    scenarios = [
      [
        '__ad_hoc__',
        {
          name: `ad-hoc (${args.tenant})`,
          description: `ad-hoc message: "${args.message}"`,
          tenantId: args.tenant!,
          turns: args.message!.split('||').map((m, i) => ({
      message: m.trim(),
      ...(i === 0 && args.image && { image: args.image }),
    })),
        },
      ],
    ];
  } else {
    scenarios = selection;
  }

  const startedAt = new Date();
  const runs: ScenarioRunLog[] = [];
  const skipped: string[] = [];
  for (const [key, original] of scenarios) {
    let scenario: SimulatorScenario;
    try {
      scenario = { ...original, tenantId: await runner.resolveTenantId(original.tenantId) };
    } catch (err) {
      // Tenants that exist only on prod are skipped in batch runs, not fatal.
      if (err instanceof TenantNotFoundError && (args.all || args.tenant) && selection !== 'ad-hoc') {
        skipped.push(`${key} (${original.tenantId})`);
        continue;
      }
      throw err;
    }
    printHeader(scenario);
    const restore = await applyFlowConfigOverride(dataSource, scenario);
    let turns: ScenarioTurnLog[];
    try {
      turns = await runner.run(scenario, IDENTITY, {
        source: 'simulator_cli',
        modelOverride: args.model ?? undefined,
        catalogPrompt: args.catalogPrompt ?? undefined,
        onTurn: printTurn,
      });
    } finally {
      await restore();
    }
    runs.push({
      scenario: key,
      name: scenario.name,
      description: scenario.description,
      tenantId: scenario.tenantId,
      flaky: scenario.flaky === true,
      expectedFailure: scenario.expectedFailure ?? null,
      timestamp: new Date().toISOString(),
      turns,
      ...(scenario.contact?.background && { background: scenario.contact.background }),
    });
  }

  if (skipped.length) {
    console.log(`\n${c.yellow}Skipped ${skipped.length} scenario(s) — tenant not in this environment:${c.reset}`);
    for (const s of skipped) console.log(`  ${c.dim}${s}${c.reset}`);
  }
  printSummary(runs);

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const label = args.all ? 'all' : (args.scenario ?? args.tenant ?? 'run');
  const logFile = args.out
    ? path.resolve(args.out)
    : path.join(process.cwd(), `simulator-output-${label}-${timestamp}.json`);
  fs.writeFileSync(logFile, JSON.stringify(runs, null, 2));
  const transcriptFile = `${logFile.replace(/\.json$/i, '')}.md`;
  fs.writeFileSync(transcriptFile, renderTranscript(runs, { label, startedAt: startedAt.toISOString() }));
  console.log(`\n${c.dim}Log saved: ${logFile}${c.reset}`);
  console.log(`${c.dim}Transcript: ${transcriptFile}${c.reset}`);

  await app.close();
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
