import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { ACTION_KINDS } from './lib/inference/speed.mjs';
import { callsOwnMove, setsFromLog } from './lib/replay-source.mjs';

const require = createRequire(import.meta.url);
const { BattleStream, Dex, Teams, toID } = require('pokemon-showdown');

// 1. Provision to ensure config exists
import './provision-local-server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RUNTIME_DIR = path.join(process.cwd(), 'runtime');
const configPath = path.join(RUNTIME_DIR, 'config', 'config.js');
const QUEUE = 'runtime/sim/battle-queue.ts';
const queuePath = path.join(RUNTIME_DIR, 'sim', 'battle-queue.ts');

/**
 * The kinds of action the simulator queues, read off its own source: the keys
 * of the order table `resolveAction` gives each kind, and the kinds it lets
 * through with none, which sort at the moves' 200. Null when either is not
 * where it was, or holds anything but plain names: the simulator changed, and
 * this reading has to be looked at again rather than pass on part of it.
 */
function queuedKinds(source) {
  const table = /const orders\b[^=]*=\s*\{([^}]*)\};/.exec(source);
  if (!table) return null;
  const free = /if \(!\[([^\]]*)\]\.includes\(action\.choice\)\)/.exec(source.slice(table.index));
  if (!free) return null;
  const kinds = [];
  for (const raw of table[1].split('\n')) {
    const line = raw.replace(/\/\/.*/, '').trim();
    if (!line) continue;
    const entry = /^(\w+)\s*:\s*\d+\s*,?$/.exec(line);
    if (!entry) return null;
    kinds.push(entry[1]);
  }
  for (const raw of free[1].split(',')) {
    const entry = /^'(\w+)'$/.exec(raw.trim());
    if (!entry) return null;
    kinds.push(entry[1]);
  }
  return kinds.length ? kinds : null;
}

/**
 * What does not agree between the kinds the simulator queues and the order
 * reader's two lists (`ACTION_KINDS`, speed.mjs), one message per kind. A kind
 * on neither list is one whose order is skipped without a word, as faint
 * replacements' was; a listed kind the simulator no longer queues means the
 * lists were written for another Showdown.
 */
function actionKindFailures(source, { read, ignored }) {
  const queued = queuedKinds(source);
  if (!queued) {
    return [`the action order table (resolveAction's \`orders\`, and the kinds it lets through with none) is not where scripts/local-check.mjs reads it in ${QUEUE}. The simulator changed: find the table and fix the reading there.`];
  }
  const out = [];
  const listed = new Set([...read, ...Object.keys(ignored)]);
  for (const kind of read) {
    if (Object.hasOwn(ignored, kind)) out.push(`speed.mjs lists the action kind '${kind}' both as read and as ignored. Keep one.`);
  }
  for (const [kind, why] of Object.entries(ignored)) {
    if (typeof why !== 'string' || !why.trim()) out.push(`speed.mjs ignores the action kind '${kind}' without saying why. Give the reason beside it in ACTION_KINDS.ignored.`);
  }
  for (const kind of queued) {
    if (!listed.has(kind)) out.push(`the simulator queues the action kind '${kind}' (${QUEUE}), and speed.mjs neither reads its order nor lists it as ignored. Read it there, or add it to ACTION_KINDS.ignored with why skipping it loses no order.`);
  }
  for (const kind of listed) {
    if (!queued.includes(kind)) out.push(`speed.mjs lists the action kind '${kind}' as ${read.includes(kind) ? 'read' : 'ignored'}, but the simulator no longer queues it (${QUEUE}). Find what took its place, classify that in speed.mjs, and drop '${kind}'.`);
  }
  return out;
}

if (fs.existsSync(configPath)) {
  const content = fs.readFileSync(configPath, 'utf-8');
  if (!content.includes("'127.0.0.1'") && !content.includes('"127.0.0.1"')) {
    console.error('FAIL: bindaddress is not 127.0.0.1');
    process.exit(1);
  }
} else {
  console.error('FAIL: config.js not found.');
  process.exit(1);
}

// Every action kind the simulator queues is one the order reader reads or sets
// aside on purpose
if (!fs.existsSync(queuePath)) {
  console.error(`FAIL: ${QUEUE} not found.`);
  process.exit(1);
}
const kindFailures = actionKindFailures(fs.readFileSync(queuePath, 'utf-8'), ACTION_KINDS);
if (kindFailures.length) {
  for (const failure of kindFailures) console.error(`FAIL: ${failure}`);
  process.exit(1);
}
console.log(`PASS: every action kind the simulator queues is read (${ACTION_KINDS.read.length}) or ignored with a reason (${Object.keys(ACTION_KINDS.ignored).length}) by the order reader.`);

/**
 * One short doubles battle: the hidden Snorlax's Strength is never chosen.
 * Sleep Talk calls it. A closed reading must keep Strength, and must not keep
 * a move Metronome called.
 */
async function calledMoveFailures() {
  const formatid = 'gen9championsvgc2026regmc';
  const mon = (species, ability, item, moves) => ({
    name: species, species, ability, item, moves, nature: 'Serious', level: 50, gender: 'M',
    evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  });
  const splash = (species, ability, item) => mon(species, ability, item, ['Splash']);
  const sides = [
    [
      { ...mon('Amoonguss', 'Effect Spore', 'Heat Rock', ['Spore', 'Splash']), evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 32 } },
      splash('Torkoal', 'Shell Armor', 'Damp Rock'),
      splash('Mudsdale', 'Own Tempo', 'Light Clay'),
      splash('Slowbro', 'Oblivious', 'Smooth Rock'),
    ],
    [
      mon('Snorlax', 'Thick Fat', 'Leftovers', ['Sleep Talk', 'Strength']),
      splash('Avalugg', 'Own Tempo', 'Icy Rock'),
      splash('Slowking', 'Oblivious', 'Terrain Extender'),
      splash('Blastoise', 'Torrent', 'Mystic Water'),
    ],
  ];
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
  const choose = (request, sideId) => {
    if (request.teamPreview) return 'team 1234';
    return request.active.map((active) => {
      if (!active) return 'pass';
      const want = sideId === 'p1' ? 'spore' : (active.moves.some(m => toID(m.move) === 'sleeptalk') && request.side?.pokemon?.[0]?.condition?.includes('slp') ? 'sleeptalk' : 'splash');
      let idx = active.moves.findIndex(m => toID(m.move) === want);
      if (idx < 0) idx = active.moves.findIndex(m => toID(m.move) === 'splash');
      if (idx < 0) idx = 0;
      const move = active.moves[idx];
      const aimed = move.target && !['self', 'allySide', 'allyTeam', 'all', 'foeSide', 'allAdjacent', 'randomNormal'].includes(move.target);
      return `move ${idx + 1}${aimed ? ' 1' : ''}`;
    }).join(', ');
  };
  try {
    await stream.write(`>start ${JSON.stringify({ formatid, seed: [1, 2, 3, 4] })}`);
    const battle = stream.battle;
    for (const [i, team] of sides.entries()) {
      await stream.write(`>player p${i + 1} ${JSON.stringify({ name: i ? 'Hidden' : 'Known', team: Teams.pack(team) })}`);
    }
    for (let guard = 0; guard < 30 && !battle.ended && battle.turn <= 2; guard++) {
      const owing = battle.sides.filter(s => s.activeRequest && !s.activeRequest.wait && !s.isChoiceDone());
      if (!owing.length) throw new Error('no side owes a choice');
      for (const side of owing) {
        const choice = choose(side.activeRequest, side.id);
        await stream.write(`>${side.id} ${choice}`);
        if (side.choice.error) throw new Error(`${side.id} "${choice}": ${side.choice.error}`);
      }
    }
    const lines = battle.log.filter(l => typeof l === 'string');
    const called = lines.some(l => l.startsWith('|move|p2a: Snorlax|Strength|') && l.includes('[from] move: Sleep Talk'));
    if (!called) return ['Sleep Talk never called Strength, so the closed-sheet reading was not exercised'];
    const read = setsFromLog(lines, 'p2', formatid);
    const snorlax = read.sets.find(s => s.species === 'Snorlax');
    const failures = [];
    if (!snorlax?.moves.includes('Strength')) failures.push('a move Sleep Talk called from the user\'s own slots was not kept on the closed set');
    if (!snorlax?.moves.includes('Sleep Talk')) failures.push('Sleep Talk itself was not kept on the closed set');
    const borrowed = setsFromLog([...lines, '|move|p2a: Snorlax|Thunderbolt|p1a: Amoonguss|[from] move: Metronome'], 'p2', formatid);
    const after = borrowed.sets.find(s => s.species === 'Snorlax');
    if (after?.moves.includes('Thunderbolt')) failures.push('a move Metronome called was kept as if it were one of the user\'s own');
    const dex = Dex.forFormat(formatid);
    if (!callsOwnMove(dex, 'move: Sleep Talk') || callsOwnMove(dex, 'move: Metronome') || callsOwnMove(dex, 'move: Assist')) {
      failures.push('the caller test no longer matches moves that pick from the user\'s own slots');
    }
    if (snorlax?.moves.includes('Strength')) {
      const patched = battle.inputLog.map((line) => {
        if (!line.startsWith('>player p2 ')) return line;
        const meta = JSON.parse(line.slice(line.indexOf('{')));
        const team = Teams.unpack(meta.team).map(set => (
          set.species === 'Snorlax' ? { ...set, moves: snorlax.moves } : set
        ));
        return `>player p2 ${JSON.stringify({ ...meta, team: Teams.pack(team) })}`;
      });
      const again = new BattleStream({ keepAlive: true });
      const drainAgain = (async () => { for await (const chunk of again) { /* discard */ } })();
      try {
        for (const line of patched) await again.write(line);
        const replayed = again.battle.log.filter(l => typeof l === 'string');
        if (!replayed.some(l => l.startsWith('|move|p2a: Snorlax|Strength|') && l.includes('[from] move: Sleep Talk'))) {
          failures.push('replaying with the closed set did not call the move Sleep Talk had picked');
        }
      } finally {
        again.destroy?.();
        await Promise.race([drainAgain, Promise.resolve()]);
      }
    }
    return failures;
  } finally {
    stream.destroy?.();
    await Promise.race([drain, Promise.resolve()]);
  }
}

// Test format loading dynamically from the provisioned runtime
import('file://' + path.join(RUNTIME_DIR, 'dist', 'sim', 'dex.js')).then(async (mod) => {
  const Dex = mod.default.Dex;
  const format = Dex.formats.get('gen9championsvgc2026regmc');
  if (!format.exists) {
    console.error('FAIL: Format gen9championsvgc2026regmc not found in the simulator.');
    process.exit(1);
  }
  console.log('PASS: loopback configuration and format verification successful.');
  const called = await calledMoveFailures();
  if (called.length) {
    for (const failure of called) console.error(`FAIL: ${failure}`);
    process.exit(1);
  }
  console.log('PASS: a move called from the user\'s own slots is kept on a closed sheet, and a borrowed call is not.');
  process.exit(0);
}).catch(err => {
  console.error('Error verifying format:', err);
  process.exit(1);
});
