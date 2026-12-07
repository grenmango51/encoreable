import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'url';
import { evidencePass } from './lib/inference/evidence.mjs';
import { applyStar, applyStarFocalProofs, indexJoints } from './lib/inference/joints.mjs';
import { FLAT, KEYS, SPAN, aliveOf, containsSpread, freshKnowledge, intersectKnowledge, keyOf, newTie, tieHas } from './lib/inference/knowledge.mjs';
import { ACTION_KINDS, moveReseatsQueue } from './lib/inference/speed.mjs';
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

// Two partners can each support a focal key while requiring different
// focal Attacks. Exchange the end groups without changing their point budgets.
function checkStarCutoffs() {
  const focalKeys = [keyOf(0, 0, 2), keyOf(0, 1, 1), keyOf(0, 2, 0)];
  const partnerKeys = [keyOf(0, 0, 0), keyOf(0, 1, 0)];
  const pairs = [[1, 2], [1, 1], [2, 1]];
  const mask = value => [1 << value, 0];
  const classes = 10_000;
  const keyBudget = 10_000;
  const knowledge = (keys) => {
    const kn = freshKnowledge({}, false);
    kn.keys.fill(0);
    for (const k of keys) kn.keys[k] = 1;
    kn.dom.atk.fill(0);
    kn.dom.atk.fill(1, 1, 3);
    kn.dom.spa.fill(0);
    kn.dom.spa[0] = 1;
    kn.dom.spe.fill(0);
    kn.dom.spe[0] = 1;
    return kn;
  };
  const run = (order, limits = {}, later = () => {}) => {
    const focal = knowledge(focalKeys);
    const arms = ['p2:0', 'p2:1'].map((side, i) => {
      const partner = knowledge(partnerKeys);
      partner.ties.atk = newTie();
      partnerKeys.forEach((k, j) => partner.ties.atk.set(mask(j + 1), 2 * k));
      const [out, back] = indexJoints([
        { attacker: 'p1:0', defender: side, stat: 'atk', rows: partnerKeys.map((k, j) => [k, ...mask(j + 1)]) },
        { attacker: side, defender: 'p1:0', stat: 'atk', rows: focalKeys.map((k, j) => [k, ...mask(order[j][i])]) },
      ]);
      return { partner, outgoing: [out], incoming: [back], rules: [] };
    });
    const work = { star: true, keys: keyBudget, classes, flat: 10_000, planes: 100, profiles: 100, 'speed tests': 0, ...limits };
    const proofs = [];
    applyStar(focal, arms, work, proofs);
    const beforeProofs = { keys: aliveOf(focal.keys), work: work.keys };
    later(focal, work);
    applyStarFocalProofs(proofs, work);
    const keys = [focal, ...arms.map(arm => arm.partner)].map(kn => aliveOf(kn.keys));
    return { work, keys, beforeProofs, focalAttack: aliveOf(focal.dom.atk), attackTie: focal.ties.atk };
  };

  const input = [focalKeys, partnerKeys, partnerKeys];
  for (const order of [pairs, pairs.toReversed()]) {
    const full = run(order);
    assert.equal(full.work.capped, undefined);
    assert.deepEqual(full.keys, [[focalKeys[1]], [partnerKeys[0]], [partnerKeys[0]]]);
    assert.deepEqual(full.focalAttack, [1]);

    const grouping = run(order, { keys: focalKeys.length - 1 });
    assert.equal(grouping.work.capped, 'keys');
    assert.equal(grouping.work.phase, 'grouping keys');
    assert.deepEqual(grouping.keys, input);

    const matching = run(order, { planes: 2 });
    assert.equal(matching.work.capped, 'planes');
    assert.equal(matching.work.phase, 'arm matching');
    assert.deepEqual(matching.keys, [focalKeys.slice(1), partnerKeys, partnerKeys]);
    assert.deepEqual(matching.focalAttack, [1, 2]);

    const reverse = run(order, { classes: classes - full.work.classes - 1 });
    assert.equal(reverse.work.capped, 'classes');
    assert.equal(reverse.work.phase, 'partner projection');
    assert.deepEqual(reverse.keys, [full.keys[0], partnerKeys, partnerKeys]);
    assert.deepEqual(reverse.focalAttack, full.focalAttack);

    for (const capped of [grouping, matching, reverse]) {
      for (const [i, keys] of full.keys.entries()) {
        assert(keys.every(k => capped.keys[i].includes(k)), `${capped.work.phase} cut a key kept by the full star`);
      }
    }
  }

  // The two surviving keys require different Attack values. The ordinary
  // sweep pays for grouping regardless of whether a reverse scan finishes.
  const tieOrder = [[1, 2], [1, 1], [2, 2]];
  const keyVisits = focalKeys.length + 2 * partnerKeys.length;
  const tied = run(tieOrder);
  assert.equal(tied.work.capped, undefined);
  assert.equal(tied.work.keys, keyBudget - keyVisits);
  assert.deepEqual(tied.keys, [focalKeys.slice(1), partnerKeys, partnerKeys]);
  assert.deepEqual(tied.focalAttack, [1, 2]);
  const attackByKey = tied.keys[0].map(k => tied.focalAttack.filter(attack => tieHas(tied.attackTie, k, attack)));
  assert.deepEqual(attackByKey, [[1], [2]]);

  const reverseClasses = classes - tied.work.classes - 1;
  const publication = focalKeys.length + KEYS + FLAT.length * SPAN;
  const paid = run(tieOrder, { keys: keyVisits + publication, classes: reverseClasses }, (_, work) => {
    work.flat = 0;
  });
  assert.equal(paid.work.capped, 'classes');
  assert.equal(paid.work.phase, 'partner projection');
  assert.deepEqual(paid.beforeProofs, { keys: focalKeys, work: publication });
  assert.equal(paid.work.keys, 0);
  assert.deepEqual(paid.keys, tied.keys);
  assert.deepEqual(paid.focalAttack, tied.focalAttack);
  assert.deepEqual(paid.attackTie, tied.attackTie);

  const allocation = run(tieOrder, { keys: keyVisits + publication - 1, classes: reverseClasses });
  assert.equal(allocation.work.capped, 'classes');
  assert.equal(allocation.work.phase, 'partner projection');
  assert.equal(allocation.work.keys, publication - 2);
  assert.deepEqual(allocation.keys, tied.keys);
  assert.deepEqual(allocation.focalAttack, [1, 2]);
  assert.equal(allocation.attackTie, undefined);

  const later = run(tieOrder, { classes: reverseClasses }, focal => {
    focal.keys[focalKeys[1]] = 0;
    focal.ties.atk = newTie();
    focal.ties.atk.set(mask(1), 2 * focalKeys[2]);
  });
  assert.deepEqual(later.keys[0], [focalKeys[2]]);
  assert(!tieHas(later.attackTie, focalKeys[2], 1));
  assert(!tieHas(later.attackTie, focalKeys[2], 2));
  console.log('PASS: complete damage stars preserve their key budget and cutoff results preserve all full-scan keys.');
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
  checkStarCutoffs();
  await checkUnshownMoveCategory(Dex.forFormat(format), format.id);
  process.exit(0);
}).catch(err => {
  console.error('Error running checks:', err);
  process.exit(1);
});
