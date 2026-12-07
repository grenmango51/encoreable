import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'url';
import { evidencePass } from './lib/inference/evidence.mjs';
import { containsSpread, freshKnowledge, intersectKnowledge } from './lib/inference/knowledge.mjs';
import { ACTION_KINDS, moveReseatsQueue } from './lib/inference/speed.mjs';
import { CHOICE_COMMANDS, REQUEST_FIELDS } from './lib/oracle-choices.mjs';
import { battleLines } from './lib/protocol.mjs';
import { armLine, parseSpec } from './lib/rng-control.mjs';

// 1. Provision to ensure config exists
import './provision-local-server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RUNTIME_DIR = path.join(process.cwd(), 'runtime');
const configPath = path.join(RUNTIME_DIR, 'config', 'config.js');
const QUEUE = 'runtime/sim/battle-queue.ts';
const queuePath = path.join(RUNTIME_DIR, 'sim', 'battle-queue.ts');
const require = createRequire(import.meta.url);
const { BattleStream, Teams } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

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

const sideSource = fs.readFileSync(path.join(RUNTIME_DIR, 'sim', 'side.ts'), 'utf8').replace(/\r\n/g, '\n');
for (const [type, classified] of Object.entries(REQUEST_FIELDS)) {
  const declarations = [...sideSource.matchAll(new RegExp(`\\binterface\\s+${type}\\b`, 'g'))];
  assert.equal(declarations.length, 1, `Expected one Showdown declaration for ${type}`);
  const declaration = /^interface \w+ \{\n([\s\S]*?)^\};?$/m.exec(sideSource.slice(declarations[0].index));
  assert.ok(declaration?.index === 0, `Cannot read Showdown's ${type} declaration`);
  const members = declaration[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').split('\n');
  const fields = members.map(line => line.trim()).filter(Boolean).map(line => {
    const member = /^(?:readonly\s+)?(\w+)\??:\s*[^;]+;$/.exec(line);
    assert.ok(member, `Unclassified Showdown declaration in ${type}: ${line}`);
    return member[1];
  });
  assert.deepEqual(fields.sort(), [...classified].sort(), `Classify every Showdown request field in ${type}`);
}
const union = /^export type ChoiceRequest = ([^;]+);$/m.exec(sideSource)?.[1];
assert.deepEqual(union?.split(' | ').sort(), ['MoveRequest', 'SwitchRequest', 'TeamPreviewRequest', 'WaitRequest']);
const chooseSource = /^\tchoose\(input: string\) \{\n([\s\S]*?)^\t\}/m.exec(sideSource)?.[1];
assert.ok(chooseSource, "Cannot read Showdown's choice parser");
// Check the whole reviewed body, including pre-switch aliases such as
// testfight and nested move suffixes. A scan of only `case` would miss them.
assert.equal(createHash('sha256').update(chooseSource).digest('hex'),
  '8583a009c34ba8c831faa51281cbdee8b7e02a7f38555e8c0bd4a35220f726c1',
  'Showdown changed Side.choose. Review every parser branch and alias before updating the oracle and hash.');
const commands = [...chooseSource.matchAll(/^\t{3}case '(\w+)':/gm)].map(([, command]) => command);
assert.deepEqual(commands.sort(), [...CHOICE_COMMANDS].sort(), 'Classify every command the Showdown choice parser accepts');
console.log('PASS: the oracle classifies every Showdown request field and choice command.');

// A queue rewrite outside a move would bypass the order reader's move hook.
// Check the base data and the format's overrides independently on pin changes.
function checkReseatingMoves(dir, dex) {
  const site = /prioritizeAction\s*\(|\.order\s*=[^=]/;
  for (const name of ['abilities', 'items', 'conditions', 'moves']) {
    const file = path.join(RUNTIME_DIR, 'data', dir, `${name}.ts`);
    if (!fs.existsSync(file) && dir) continue;
    let key;
    for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
      const line = raw.replace(/\/\/.*$/, '');
      const entry = /^\t([a-z0-9]+): \{/.exec(line);
      if (entry) key = entry[1];
      if (!site.test(line)) continue;
      if (name !== 'moves' || !key || !moveReseatsQueue(dex.moves.get(key))) {
        throw new Error(`The order reader cannot identify the queue rewrite in ${file}: ${line.trim()}`);
      }
    }
  }
}

// Two spreads can deal the same damage while choosing different categories.
// The ally-targeted replay leaves that choice hidden.
async function checkUnshownMoveCategory(dex, formatid) {
  const member = (species, ability, moves = ['Protect'], nature = 'Serious', evs = {}) =>
    ({ species, ability, moves, nature, evs, gender: 'M', level: 50 });
  const real = member('Slowbro-Galar', 'Own Tempo', ['Shell Side Arm'], 'Modest', { spa: 32 });
  const scaffold = { ...real, nature: 'Adamant', evs: { atk: 32 } };
  const ally = member('Umbreon', 'Inner Focus', ['Moonlight'], 'Naughty', { def: 5, spd: 2 });
  const bench = [member('Raichu', 'Static'), member('Gengar', 'Cursed Body'),
    member('Torkoal', 'Shell Armor'), member('Pelipper', 'Keen Eye')];
  const foes = [member('Dragonite', 'Inner Focus'), member('Snorlax', 'Immunity'), ...bench];
  const player = (id, name, sets) => `>player ${id} ${JSON.stringify({ name, team: Teams.pack(sets) })}`;
  const input = attacker => [
    `>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
    player('p1', 'One', [attacker, ally, ...bench]),
    player('p2', 'Two', foes),
    '>p1 team 1234', '>p2 team 1234',
    ...['nocrit', 'maxdmg'].map(rule => armLine(parseSpec(`${rule} p1:slowbrogalar shellsidearm p1:umbreon`))),
    armLine(parseSpec('noproc any shellsidearm')),
    '>p1 move 1 -2, move 1', '>p2 move 1, move 1',
  ];
  const play = async (inputLog, category) => {
    const stream = new BattleStream({ keepAlive: true });
    const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
    try {
      await stream.write(inputLog.join('\n'));
      const { battle } = stream;
      assert.equal(battle.p1.active[0].lastMoveUsed.category, category);
      return battleLines(extractChannelMessages(battle.log.join('\n'), [1])[1]);
    } finally {
      stream.destroy();
      await drain;
    }
  };
  const observed = await play(input(real), 'Special');
  const inputLog = input(scaffold);
  assert.deepEqual(await play(inputLog, 'Physical'), observed);
  assert(observed.includes('|move|p1a: Slowbro|Shell Side Arm|p1b: Umbreon'));
  assert(observed.includes('|-damage|p1b: Umbreon|95/170'));

  const hidden = freshKnowledge({ ...scaffold, nature: null }, false, false, dex);
  const knowledge = new Map([['p1:0', hidden], ['p1:1', freshKnowledge(ally, true)]]);
  const pass = await evidencePass({ inputLog, observed, channel: 1, knowledge, cache: new Map(), record: true, natureHits: true });
  assert.equal(pass.cutoff, null);
  const { keys, flat, ties } = pass.recs.find(r => r.id === 'p1:0');
  intersectKnowledge(hidden, keys, flat, ties);
  assert(containsSpread(hidden, real.evs, real.nature), 'the hit removed the real Modest Slowbro-Galar spread');
  console.log('PASS: an ally hit with an unshown move category keeps the real spread.');
}

// Test format loading dynamically from the provisioned runtime
import('file://' + path.join(RUNTIME_DIR, 'dist', 'sim', 'dex.js')).then(async (mod) => {
  const Dex = mod.default.Dex;
  const format = Dex.formats.get('gen9championsvgc2026regmd');
  if (!format.exists) {
    console.error('FAIL: Format gen9championsvgc2026regmd not found in the simulator.');
    process.exit(1);
  }
  checkReseatingMoves('', Dex);
  checkReseatingMoves(path.join('mods', format.mod), Dex.forFormat(format));
  console.log('PASS: loopback configuration and format verification successful.');
  await checkUnshownMoveCategory(Dex.forFormat(format), format.id);
  process.exit(0);
}).catch(err => {
  console.error('Error running checks:', err);
  process.exit(1);
});
