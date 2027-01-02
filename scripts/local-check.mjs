import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'fs';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';
import path from 'path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'url';
import {
  CHOICE_VERIFICATION_VERSION, SAMPLE_AUDIT_REVISION, checkClosedItemPairs, checkCorpusChoiceProofs, checkOracleCheckpointKey, checkOracleChoiceOrder, checkOracleDecisionOrder, checkOracleNodeLimit,
  checkOracleLateLoadRejection, checkOracleReferenceText, checkOracleRestore,
  closedMimicCases, replayOracle, summarizeChoiceVerification,
} from './lib/false-oracle.mjs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { writeReconstruction } from './lib/recordings.mjs';
import { evidencePass } from './lib/inference/evidence.mjs';
import { clearCensus, takeCensus } from './lib/inference/census.mjs';
import { combineGames, inferSpreads, inferenceRecord } from './lib/inference/infer.mjs';
import { applyJoints, applyStar, applyStarProofs, indexJoints, projectSharedAttacks, projectTeamConsistency } from './lib/inference/joints.mjs';
import {
  BUDGET, FLAT, KEYED, KEYS, KEY_DEF, KEY_HP, KEY_SPD, KEY_SUM, SPAN, aliveOf, closestSpread, containsSpread, freshKnowledge, intersectKnowledge,
  narrowKeyedPair, summarise, supported,
  STAT_IDS, keyOf, newTie, packKnowledge, pinKnowledge, restrictKnowledge, spreadAt, spreadReachable, spreadsLeft, tieHas, tighten, typicalSpread, unpackKnowledge, valuesOfKnowledge,
} from './lib/inference/knowledge.mjs';
import { ACTION_KINDS, moveReseatsQueue } from './lib/inference/speed.mjs';
import { closedUsageFor, outsideUsageFields, usualSpreads, withinUsageCut } from './lib/inference/usage.mjs';
import { mimicNames, mimicSource, usageSpreads } from './lib/mimic.mjs';
import { battleDateOf, chosenMovesMissing, classifyPriorityHook, loadSource, previewDisguiseRuledOut, priorityHookFailures, setsFromLog } from './lib/replay-source.mjs';
import {
  applyJointChoice, channelLines, checkPrefix, CHOICE_COMMANDS, diverged, jointChoices, NESTED_REQUEST_FIELDS, REQUEST_FIELDS,
  replayInputChannels, replayWithLoadCheck, simulatorLoadCount, startSimulatorAudit, verifyChoiceWindow,
  verifyRebuiltWitness, verifySideChoices, withInjectedSimulatorLoad,
} from './lib/oracle-choices.mjs';
import { battleLines, inputLogChoiceShape, maskTimestamps } from './lib/protocol.mjs';
import { rememberEmptyHandlers } from './lib/reconstruct.mjs';
import { armLine, parseSpec } from './lib/rng-control.mjs';

// 1. Provision to ensure config exists
import './provision-local-server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RUNTIME_DIR = path.join(process.cwd(), 'runtime');
// The checks of the other formats take as long as everything below. They run beside it, in processes of
// their own, where loading another mod cannot disturb the audit of the VGC simulator either.
const formats = [1, 2, 3].map(share => new Promise(done => {
  const child = spawn(process.execPath, [path.join(__dirname, 'lib/check-formats.mjs'), `--share=${share}/3`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { said += text; });
  child.on('close', code => done({ code, said }));
  process.on('exit', () => child.kill());
}));
const configPath = path.join(RUNTIME_DIR, 'config', 'config.js');
const QUEUE = 'runtime/sim/battle-queue.ts';
const queuePath = path.join(RUNTIME_DIR, 'sim', 'battle-queue.ts');
const require = createRequire(import.meta.url);
const { Battle, BattleStream, Side, Teams, TeamValidator, toID } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
// The server copy has its own Dex. Load it before watching the oracle's simulator.
const { Dex: runtimeDex } = require(path.join(RUNTIME_DIR, 'dist', 'sim', 'dex.js'));
const format = runtimeDex.formats.get('gen9championsvgc2026regmd');
assert.ok(format.exists, 'Format gen9championsvgc2026regmd not found in the simulator.');
const championsDex = runtimeDex.forFormat(format);

// Compare the single scan of the slider priorities with six successive
// restrictions, including holes in the domains and exact spending.
function checkReach(kn, spread) {
  const values = Object.fromEntries(STAT_IDS.map(s => [s, Array.from({ length: SPAN }, (_, i) => i)]));
  const reach = spreadReachable(kn, values, spread);
  for (const s of STAT_IDS) {
    assert.deepEqual(reach[s], values[s].filter(v => containsSpread(kn, { ...spread, [s]: v })));
  }
}
for (const spent of [false, true]) {
  const kn = freshKnowledge({}, false, spent);
  const old = { hp: 32, atk: 32, def: 2, spa: 0, spd: 0, spe: 0 };
  for (const stat of ['spe', 'spa', 'def']) {
    assert.deepEqual(spreadAt(kn, stat, 24, old), closestSpread(restrictKnowledge(kn, stat, 24), { ...old, [stat]: 24 }));
  }
  for (let k = 0; k < KEYS; k++) if (k % 7) kn.keys[k] = 0;
  for (const stat of FLAT) for (let v = 0; v < SPAN; v++) if (v % 3 === 1) kn.dom[stat][v] = 0;
  const stats = { hp: 80, atk: 90, def: 75, spa: 85, spd: 80, spe: 100 };
  for (const order of [['spe', 'hp', 'def', 'atk', 'spd', 'spa'], ['spd', 'hp', 'atk', 'spe', 'def', 'spa']]) {
    const expected = {};
    let at = kn;
    for (const stat of order) {
      expected[stat] = aliveOf(valuesOfKnowledge(at).values[stat]).at(-1);
      at = restrictKnowledge(at, stat, expected[stat]);
    }
    assert.deepEqual(typicalSpread(kn, stats, { plus: order[0], minus: 'spa' }), expected);
    checkReach(kn, expected);
  }
  kn.keys.fill(0);
  assert.equal(typicalSpread(kn, stats), null);
}
// A defence without a floor costs less than Speed. A gap at a different
// HP reverses that order, even when both stats can pay for this edit.
for (const gap of [false, true]) {
  const kn = freshKnowledge({}, false);
  if (gap) for (let def = 0; def < SPAN; def++) kn.keys[keyOf(0, def, 0)] = 0;
  const old = { hp: 15, atk: 0, def: 0, spa: 0, spd: 25, spe: 2 };
  const { values } = valuesOfKnowledge(kn);
  const lists = Object.fromEntries(STAT_IDS.map(s => [s, aliveOf(values[s])]));
  for (const stat of ['def', 'atk', 'spa']) {
    const expected = closestSpread(restrictKnowledge(kn, stat, 32), { ...old, [stat]: 32 });
    assert.equal(expected.spe, gap ? 0 : 2);
    assert.deepEqual(spreadAt(kn, stat, 32, old, lists), expected);
  }
}
const { BATTLES, gradeBattleDate } = require('./fixtures/benchmark.js');
const itemGains = require('./fixtures/item-gains.js');
const falseFixtures = require('./fixtures/false.js');
const { simulatorFingerprint, previewMode } = startSimulatorAudit();

// Dice and target reads index even the raw lines that battleLines drops.
assert.deepEqual(maskTimestamps(['|t:|1000', '|turn|1', '|', '|t:|1001', '|turn|2']),
  ['|t:|', '|turn|1', '|', '|t:|', '|turn|2']);

const protocolWithRejoins = [
  '|player|p1|Alice|1|1250', '|turn|1', '|player|p1|', '|player|p1|Alice|2|', '|win|Alice', '|player|p2|',
];
const protocolWithPlayerMetadata = [
  '|player|p1|Alice|1', '|turn|1', '|player|p1|', '|player|p1|Alice|2', '|win|Alice', '|player|p2|',
];
assert.deepEqual(battleLines(protocolWithRejoins), ['|turn|1', '|win|Alice']);
assert.deepEqual(battleLines(protocolWithRejoins, { keepPlayerMetadata: true }), protocolWithPlayerMetadata);
assert.deepEqual(channelLines(protocolWithRejoins, 0), protocolWithPlayerMetadata);

const prefixBattle = new Battle({ formatid: format.id, seed: '1,2,3,4' });
try {
  const channel = 1;
  prefixBattle.add('turn', 2);
  prefixBattle.addMove('-anim', 'p2a: Attacker', 'Splash', 'p1a: Defender');
  const animationAt = prefixBattle.lastMoveLine;
  prefixBattle.add('t:', 1000);
  prefixBattle.add('-damage', 'p1a: Defender', () => ({ side: 'p1', secret: '37/207', shared: '17/100' }));
  const retained = channelLines(prefixBattle.log, channel);
  const removed = channelLines(prefixBattle.log.filter((_, i) => i !== animationAt), channel);
  assert.doesNotThrow(() => checkPrefix(prefixBattle, retained, channel));
  assert.doesNotThrow(() => checkPrefix(prefixBattle, removed, channel));
  for (const lines of [retained, removed]) {
    const wrong = [...lines.slice(0, -1), '|-damage|p1a: Defender|0 fnt'];
    assert.throws(() => checkPrefix(prefixBattle, wrong, channel), error => error === diverged);
  }
  prefixBattle.attrLastMove('[still]');
  assert.deepEqual(channelLines(prefixBattle.log, channel), removed);
  assert.doesNotThrow(() => checkPrefix(prefixBattle, removed, channel));
} finally {
  prefixBattle.destroy();
}
console.log('PASS: the oracle compares the immutable suffix after a removable log entry.');

const replayCheck = `import { reportCheck } from './scripts/local-replay.mjs';`;
for (const passed of [true, false]) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    ${replayCheck}
    reportCheck(${passed}, 'first check');
    reportCheck(true, 'last check');
  `], { encoding: 'utf8' });
  assert.equal(result.status, passed ? 0 : 1, result.stderr);
  assert.equal(result.stdout, `  [${passed ? 'PASS' : 'FAIL'}] first check\n  [PASS] last check\n`);
}

assert.deepEqual(inputLogChoiceShape('>p1 team 1234\n>p2 move 1 2\n>rng at 2 3\n>reseed seed\n'),
  ['>p1 ', '>p2 ', '>rng at 2 3', '>reseed seed']);

// A fatal error must exit even if a fixture connection keeps Node alive.
const replayCwd = fs.mkdtempSync(path.join(tmpdir(), 'encoreable-replay-check-'));
try {
  const original = path.join(replayCwd, 'reconstructed-game.log.json');
  assert.equal(writeReconstruction(original, 'original'), original);
  assert.equal(writeReconstruction(original, 'another team'), path.join(replayCwd, 'reconstructed-game-2.log.json'));
  assert.equal(fs.readFileSync(original, 'utf8'), 'original');
  fs.writeFileSync(path.join(replayCwd, 'replays'), '');
  const preload = `data:text/javascript,${encodeURIComponent('setInterval(() => {}, 60_000);')}`;
  const result = spawnSync(process.execPath, ['--import', preload, path.join(__dirname, 'local-replay.mjs')], {
    cwd: replayCwd, encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 1, result.error?.message || result.stderr);
  assert.match(result.stderr, /FAILED: EEXIST/);
} finally {
  fs.rmSync(replayCwd, { recursive: true, force: true });
}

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

// Guard the complete sources for request types, request builders and the
// choice parser's delegates. The handler cache also depends on the lookups in
// Battle.findPokemonEventHandlers, getCallback and the Pokemon effect getters.
// A changed nested type or helper must stop a pin
// upgrade even if the outer request fields and Side.choose are unchanged.
const oracleSources = {
  'sim/side.ts': '789e9ddfd76bb38b17c00d99faa6d835fbefe737cf35dd6e694e6a5dca18b9c1',
  'sim/battle.ts': '1dce17358654dc2d0448468724666e0d703749d4cedb855412b137e5192afc09',
  'sim/battle-queue.ts': '029c257b2a8ef4ada6c96d63319b4d2290ad3f6b4ee168b18c232e4d05b98b87',
  'sim/pokemon.ts': 'd94a6fdee0990f49f800fdf7320e17ea3aeb5c1cd0fff6133fe10ed3077504aa',
  'sim/battle-actions.ts': 'b9ccc12accdaa1189dcfdd6807c8d4a955756d46f8299ac9b0ab08edb38f7236',
  'sim/global-types.ts': 'b7a6d28af138023ed5dff3154b7e97ee8ab2645014857ebdfca859b65a4af4f5',
  'sim/dex.ts': 'e4541bdef8f8256e045549969b6b20a27083fd7078af91f59ac378335efee2b5',
  'sim/dex-data.ts': '6721e00d27766f1f981bd8c67a119cb838a5cd52de54520b807ac3e78eb80b6b',
  'sim/dex-moves.ts': '050374504829be3c0d449629de2e9e8a02330b293462b694e868ded28d18b1b8',
  'sim/dex-formats.ts': 'a72e468312e27f6a67f9563c717f6119f72236b5c23b144ae769e3fa3168e425',
  'lib/utils.ts': 'b4a8ff445c043c97dfcbe85cfdf3b39c298ffb186ed3bec9bd86324d962b0978',
  'data/mods/champions/scripts.ts': '9271e6fdbbc66adeb6c0ae3e449b0b6e2542f50ddb97c3f6389059abc6d373ae',
  'data/mods/championsregmb/scripts.ts': 'efebc59baa78aa99cf6d98d7bf572b8141abbff804d1f9f6d17b77de479b0919',
};
const readSource = file => fs.readFileSync(path.join(RUNTIME_DIR, file), 'utf8').replace(/\r\n/g, '\n');
for (const [file, reviewed] of Object.entries(oracleSources)) {
  const actual = createHash('sha256').update(readSource(file)).digest('hex');
  assert.equal(actual, reviewed, `Showdown changed ${file}. Review its request shapes and choice parsing before updating the oracle guard.`);
}
assert.equal(previewMode, 'reviewed', `Review Showdown startup before updating the preview fingerprint (${simulatorFingerprint}).`);
console.log('PASS: the loaded Showdown modules match the reviewed preview fingerprint.');

const sideSource = readSource('sim/side.ts');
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
const statsSource = readSource('sim/dex.ts');
assert.match(statsSource, /\btype StatsExceptHPTable = \{ \[stat in StatIDExceptHP\]: number \};/);
const stats = /\btype StatIDExceptHP = ([^;]+);/.exec(statsSource)?.[1];
assert.ok(stats, "Cannot read Showdown's stats request keys");
assert.deepEqual(stats.split(' | ').map(stat => /^'(\w+)'$/.exec(stat)?.[1]).sort(), [...NESTED_REQUEST_FIELDS.stats].sort());
const nestedEntries = {
  'maxMoves entry': /^\tmaxMoves: \(\{ ([^{}]+) \}\)\[\];$/m.exec(sideSource)?.[1],
  'canZMove entry': /^type ZMoveOptions = \(\{ ([^{}]+) \} \| null\)\[\];$/m.exec(readSource('sim/global-types.ts'))?.[1],
};
for (const [type, members] of Object.entries(nestedEntries)) {
  assert.ok(members, `Cannot read Showdown's ${type} declaration`);
  const fields = members.split(', ').map(member => /^(\w+)\??:\s*\w+$/.exec(member)?.[1]);
  assert.deepEqual(fields.sort(), [...NESTED_REQUEST_FIELDS[type]].sort(), `Classify every Showdown request field in ${type}`);
}
const chooseSource = /^\tchoose\(input: string\) \{\n([\s\S]*?)^\t\}/m.exec(sideSource)?.[1];
assert.ok(chooseSource, "Cannot read Showdown's choice parser");
const commands = [...chooseSource.matchAll(/^\t{3}case '(\w+)':/gm)].map(([, command]) => command);
assert.deepEqual(commands.sort(), [...CHOICE_COMMANDS].sort(), 'Classify every command the Showdown choice parser accepts');
console.log('PASS: the oracle classifies every Showdown request field and choice command.');

function submittedRound(requests, choices) {
  const submitted = [];
  const battle = {
    sides: requests.map((activeRequest, i) => ({ id: `p${i + 1}`, activeRequest, isChoiceDone: () => i === 1 })),
    choose(side, choice) {
      submitted.push([side, choice]);
      for (const player of this.sides) player.activeRequest = { wait: false };
      return true;
    },
  };
  return { accepted: applyJointChoice(battle, choices), submitted };
}
const replacement = 'switch 3';
const choosing = { wait: false };
const waiting = { wait: true };
const rejected = { accepted: false, submitted: [] };
assert.deepEqual(submittedRound([choosing, waiting], [replacement, null]), { accepted: true, submitted: [['p1', replacement]] });
assert.deepEqual(submittedRound([choosing, waiting], [replacement, replacement]), rejected);
assert.deepEqual(submittedRound([choosing, choosing], [replacement, null]), rejected);
assert.deepEqual(submittedRound([choosing, null], [replacement, null]), rejected);
console.log('PASS: the oracle checks both starting requests before submitting either choice.');

{
  const player = { team: Teams.pack([{ species: 'Pikachu', ability: 'Static', moves: ['Protect'] }]) };
  const battle = new Battle({ formatid: 'gen9championsvgc2026regmd', p1: player, p2: player, seed: '1,2,3,4' });
  try {
    const p = battle.p1.pokemon[0];
    const find = battle.findPokemonEventHandlers;
    rememberEmptyHandlers(battle, true);
    assert.notEqual(battle.findPokemonEventHandlers, find);
    const query = () => battle.findPokemonEventHandlers(p, 'onUpdate');
    assert.equal(query().length, 0);
    query().push({});
    assert.equal(query().length, 0, 'a caller appends listeners to its own list');
    p.item = 'sitrusberry';
    assert.equal(query().length, 1, 'a new item must invalidate a miss');
    p.item = '';
    assert.equal(query().length, 0);
    p.volatiles.test = { duration: 1 };
    assert.equal(query().length, 0);
    assert.equal(battle.findPokemonEventHandlers(p, 'onUpdate', 'duration').length, 1,
      'a duration query needs the live state even if the callback is absent');
  } finally { battle.destroy(); }
}
console.log('PASS: simulator handler misses are scoped to the live effects.');

{
  // The same questions to a battle left alone, as what each side holds changes.
  const team = Teams.pack([
    { species: 'Pikachu', ability: 'Static', moves: ['Protect'] }, { species: 'Raichu', ability: 'Static', moves: ['Protect'] },
    { species: 'Incineroar', ability: 'Intimidate', moves: ['Protect'] }, { species: 'Torkoal', ability: 'Drought', moves: ['Protect'] },
  ]);
  const battles = [0, 1].map(() => new Battle({
    formatid: 'gen9championsvgc2026regmd', p1: { team }, p2: { team }, seed: '1,2,3,4',
  }));
  try {
    for (const b of battles) for (const side of ['p1', 'p2']) b.choose(side, 'team 1234');
    rememberEmptyHandlers(battles[0], false);
    assert.notEqual(battles[0].findEventHandlers, battles[1].findEventHandlers);
    const events = ['Update', 'SwitchIn', 'ModifyDamage', 'BasePower', 'ModifySpe', 'TryHit', 'Residual', 'SetStatus', 'Weather'];
    const changes = [
      () => {},
      b => { b.p1.active[0].item = 'sitrusberry'; b.p2.active[1].item = 'choicescarf'; },
      b => { b.p2.active[0].ability = 'intimidate'; b.p1.active[1].status = 'par'; },
      b => { b.p1.addSideCondition('tailwind', b.p1.active[0]); b.p2.addSideCondition('reflect', b.p2.active[0]); },
      b => b.field.setWeather('raindance', b.p1.active[0]),
      b => { b.p1.active[0].addVolatile('protect'); b.p2.addSlotCondition(b.p2.active[0], 'wish', b.p2.active[0]); },
      b => { b.p1.active[0].item = ''; b.p1.removeSideCondition('tailwind'); b.field.clearWeather(); b.p2.active[1].hp = 0; },
    ];
    const found = (b, event, target, source) => b.findEventHandlers(target, event, source)
      .map(h => [h.effect.id, String(h.effectHolder), typeof h.callback, h.end ? 'ends' : '']);
    for (const change of changes) {
      for (const b of battles) change(b);
      for (const event of [...events, ...events]) {
        for (const [t, s] of [['p1', 'p2'], ['p2', 'p1'], ['p1', null]]) {
          for (const i of [0, 1]) {
            const [asked, real] = battles.map(b => found(b, event, b[t].active[i], s && b[s].active[1 - i]));
            assert.deepEqual(asked, real, `${event} asks the same listeners in the same order`);
          }
        }
        const [asked, real] = battles.map(b => found(b, event, b));
        assert.deepEqual(asked, real);
      }
    }
  } finally { for (const b of battles) b.destroy(); }
}
console.log('PASS: an event asks the listeners the simulator would, in its order, as the effects change.');

function checkChoiceOmission() {
  const team = Teams.pack([
    { species: 'Pikachu', ability: 'Static', moves: ['Protect'] },
    { species: 'Raichu', ability: 'Static', moves: ['Protect'] },
  ]);
  const player = { team };
  const battle = new Battle({ formatid: 'gen9championsvgc2026regmd', p1: player, p2: player, seed: '1,2,3,4' });
  try {
    assert.ok(battle.p1.activeRequest?.teamPreview);
    const fork = () => {
      const trial = Battle.fromJSON(JSON.stringify(battle.toJSON()));
      trial.restart(() => {});
      return trial;
    };
    const options = { index: 0, fork, spend: () => true, preview: true };
    const full = ['team [1,2]', 'team [2,1]'];
    const omitted = verifySideChoices(battle.p1, null, full.slice(0, 1), options);
    assert.equal(omitted.status, 'different');
    assert.ok(omitted.missing.includes(full[1]));
    assert.ok(omitted.unexplored.includes(full[1]));
    const hinted = verifySideChoices(battle.p1, full[1], full.slice(0, 1), options);
    assert.equal(hinted.status, 'different');
    assert.ok(!hinted.unexplored.includes(full[1]));
    const limited = verifySideChoices(battle.p1, null, full, { ...options, spend: () => false });
    assert.equal(limited.status, 'unverified');
    assert.equal(limited.reason, 'choice verification trial limit');
    const failed = verifySideChoices(battle.p1, null, full, {
      ...options,
      fork() {
        const trial = fork();
        trial.choose = (_id, input) => { throw new Error(`planted autoChoose failure on ${input}`); };
        return trial;
      },
    });
    assert.equal(failed.status, 'unverified');
    assert.equal(failed.input, 'default');
    assert.match(failed.reason, /planted autoChoose failure/);
    const checked = verifySideChoices(battle.p1, null, full, options);
    assert.equal(checked.status, 'unverified');
    assert.equal(checked.reason, 'composites sampled, new outcomes covered');
    const [expanded, reversed] = checked.preview.newOutcomes;
    assert.ok(expanded.representative);
    assert.ok(expanded.outcome.includes('|teamsize|p1|3'));
    assert.ok(reversed.outcome.includes('|teamsize|p1|3'));
    assert.ok(expanded.outcome.some(line => line.startsWith('|switch|p1a: Pikachu|')));
    assert.ok(reversed.outcome.some(line => line.startsWith('|switch|p1a: Raichu|')));
    assert.ok(reversed.representative);
    const recorded = ['team 12', 'team 12'];
    const spent = [];
    const pairs = jointChoices(battle, 0, [...channelLines(battle.log, 0), ...expanded.single], {
      preferred: recorded, fork, preview: true,
      spend(kind) {
        spent.push(kind);
        return true;
      },
    });
    assert.deepEqual(pairs.next(), { value: recorded, done: false });
    assert.deepEqual(spent, ['choiceProbes'], 'recorded preview must run before screening alternate rosters');
    assert.equal(pairs.next().done, true, 'the bracketed spelling must not repeat the recorded preview');
    assert.equal(spent.filter(kind => kind === 'choiceProbes').length, 1, 'preview aliases must be skipped before joint probing');
    const [reviewed] = verifyChoiceWindow(battle, [], { fork, limit: 256, channel: 0, preview: true });
    const [fullProduct] = verifyChoiceWindow(battle, [], { fork, limit: 256, channel: 0, preview: false });
    assert.deepEqual(fullProduct.preview.newOutcomes, reviewed.preview.newOutcomes);
    // The expanded-roster protocol rules out single orders in reviewed mode.
    // The full selector never spends trials on the production size screen.
    assert.ok(reviewed.trials > fullProduct.trials, 'reviewed choice verification must run the preview screen');
    assert.ok(omitted.preview.newOutcomes.some(result => !result.representative
      && result.outcome.some(line => line.startsWith('|switch|p1a: Raichu|'))));
    let remaining = checked.trials - 1;
    const previewLimited = verifySideChoices(battle.p1, null, full, { ...options, spend: () => remaining-- > 0 });
    assert.equal(previewLimited.status, 'unverified');
    assert.equal(previewLimited.reason, 'choice verification trial limit');
    // The recorded hints supply only single orders. The oracle has to
    // discover a compound that matches the simulator's expanded roster.
    const inputLog = [...battle.inputLog, '>p1 team 12', '>p2 team 12'];
    assert.equal(applyJointChoice(battle, ['default, team 12', 'team 12']), true);
    const observed = channelLines(battle.log, 0);
    assert.ok(observed.includes('|teamsize|p1|3'));
    const replay = replayOracle(inputLog, [team, team], observed, 0, 256);
    assert.equal(replay.verdict, 'witness', JSON.stringify(replay));
    assert.equal(replay.previewMode, 'reviewed');
    assert.ok(replay.previewProbes > 0);
    checkVerifierOnlyLoad(inputLog, [team, team], [observed, channelLines(battle.log, 1)]);
  } finally {
    battle.destroy();
  }
}
checkChoiceOmission();
console.log('PASS: the choice verifier reports omitted orders, failed probes and limits. The oracle replays a new compound preview outcome.');

function checkVerifierOnlyLoad(inputLog, packedTeams, observed) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'encoreable-choice-verifier-'));
  const lazyFile = path.join(dir, 'helper.json');
  fs.writeFileSync(lazyFile, '{}');
  const choose = Side.prototype.choose;
  const flags = ['ENCOREABLE_VERIFY_CHOICES', 'ENCOREABLE_VERIFY_ORACLE'];
  const saved = flags.map(flag => process.env[flag]);
  let attempts = 0;
  let plantLoad = false;
  Side.prototype.choose = function (input) {
    if (plantLoad && input === 'default') {
      attempts++;
      require(lazyFile);
    }
    return choose.call(this, input);
  };
  const run = channel => replayOracle(inputLog, packedTeams, observed[channel], channel, 256);
  const outcome = ({ verdict, previewMode, simulatorFingerprint }) => ({ verdict, previewMode, simulatorFingerprint });
  try {
    for (const flag of flags) process.env[flag] = '0';
    const baseline = [outcome(run(0)), outcome(run(1))];
    for (const flag of flags) process.env[flag] = '1';
    plantLoad = true;
    const first = run(0);
    plantLoad = false;
    const second = run(1);
    assert.ok(attempts > 0);
    assert.ok(!require.cache[lazyFile]);
    assert.match(first.choiceVerification.reasons.join('\n'), /diagnostic needs an unloaded Showdown module/);
    assert.deepEqual([outcome(first), outcome(second)], baseline);
    assert.ok(baseline.every(row => row.verdict === 'witness' && row.previewMode === 'reviewed'));
  } finally {
    Side.prototype.choose = choose;
    delete require.cache[lazyFile];
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [i, flag] of flags.entries()) {
      if (saved[i] === undefined) delete process.env[flag];
      else process.env[flag] = saved[i];
    }
  }
}

async function checkDirectReplayLoad() {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'encoreable-direct-replay-'));
  const lazyFile = path.join(dir, 'helper.json');
  try {
    fs.writeFileSync(lazyFile, '{}');
    for (const confirm of [true, false]) {
      let runs = 0;
      const replay = await withInjectedSimulatorLoad(lazyFile, () => replayWithLoadCheck(async () => {
        await Promise.resolve();
        require(lazyFile);
        return ++runs === 1 || confirm;
      }, Boolean));
      assert.deepEqual(replay, { output: true, matched: confirm });
      assert.equal(runs, 2);
      delete require.cache[lazyFile];
    }
  } finally {
    delete require.cache[lazyFile];
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
await checkDirectReplayLoad();
console.log('PASS: direct replays confirm witnesses in a fresh replay after a module load.');

const witnessPrefix = [
  `>start ${JSON.stringify({ formatid: format.id, seed: '1,2,3,4' })}`,
  ...[['Pikachu', 'Raichu'], ['Magikarp', 'Eevee']].map((species, side) => {
    const team = Teams.pack(species.map(name => ({ species: name, moves: ['Splash'] })));
    return `>player p${side + 1} ${JSON.stringify({ name: `Player ${side + 1}`, team })}`;
  }),
  '>p1 team 12', '>p2 team 12',
];
const completeWitness = [...witnessPrefix, '>forcetie'];
const witnessView = async log => battleLines((await replayInputChannels(log, [0]))[0], { keepPlayerMetadata: true });
const observedWitness = await witnessView(completeWitness);
const observedPrefix = await witnessView(witnessPrefix);
assert.ok(observedPrefix.length > 0 && observedPrefix.length < observedWitness.length);
assert.deepEqual(observedPrefix, observedWitness.slice(0, observedPrefix.length));
assert.equal(await verifyRebuiltWitness(completeWitness, observedWitness, 0), true);
assert.equal(await verifyRebuiltWitness(witnessPrefix, observedWitness, 0), false);
console.log('PASS: the rebuilt witness must reproduce the whole observed view.');

const oldChoiceReport = summarizeChoiceVerification([{ status: 'passed', windows: 3, trials: 15, reasons: [] }]);
assert.equal(oldChoiceReport.status, 'incomplete');
assert.equal(oldChoiceReport.verified, 0);
assert.equal(oldChoiceReport.unverified, 3);
assert.ok(oldChoiceReport.reasons.includes('outdated choice verification report'));
assert.equal(summarizeChoiceVerification([oldChoiceReport]).unverified, 3);
console.log('PASS: legacy choice verification reports stay incomplete when pooled.');

function checkSamplePooling() {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'encoreable-samples-'));
  try {
    const file = path.join(dir, 'samples.jsonl');
    const first = {
      id: 'fuzz:101', view: 'p2@p1', sample: 0, sampleSeed: '1', nodeLimit: 512, verdict: 'witness',
      turns: 1, proposals: 1, rejected: 0, runs: 5, seconds: 0.1, verification: { oracle: false, choiceLimit: null },
      auditRevision: SAMPLE_AUDIT_REVISION, simulatorFingerprint, previewMode, lateLoads: 0,
    };
    const write = second => {
      const contents = [first, { ...first, sample: 1, ...second }].map(row => JSON.stringify(row)).join('\n') + '\n';
      fs.writeFileSync(file, contents);
      return contents;
    };
    const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'local-false.mjs'), ...args], {
      encoding: 'utf8',
      env: { ...process.env, ENCOREABLE_VERIFY_ORACLE: '0', ENCOREABLE_VERIFY_CHOICES: '0' },
    });
    const resume = ['--joint-samples', '0:1', '--only', first.id, '--views', first.view, '--resume', '--out', file];
    write({});
    const pooled = run('--sample-report', file);
    assert.equal(pooled.status, 0, pooled.stderr);
    assert.match(pooled.stdout, /^Total  2 witnesses, 0 excluded/m);
    assert.match(pooled.stdout, /^Total .* 0 late module loads$/m);
    write({ previewMode: 'full' });
    const mixed = run('--sample-report', file);
    assert.equal(mixed.status, 1, mixed.stderr);
    assert.match(mixed.stderr, /pooled bounds require matching audit revisions, simulator fingerprints, preview modes and verifier settings/);

    // Sample 0 can be reused without playing a battle. Sample 1 still
    // affects the case's bound even though it is outside this resume range.
    const contents = write({ nodeLimit: 256 });
    const mismatch = run(...resume);
    assert.equal(mismatch.status, 1, mismatch.stderr);
    assert.match(mismatch.stderr, /fuzz:101 p2@p1: sample output requires the original --node-limit \(256\)/);
    assert.equal(fs.readFileSync(file, 'utf8'), contents);
    const changedSettings = write({ verification: { oracle: true, choiceLimit: null } });
    const settingsMismatch = run(...resume);
    assert.equal(settingsMismatch.status, 1, settingsMismatch.stderr);
    assert.match(settingsMismatch.stderr, /sample output requires the original oracle parity and choice verifier trial limit/);
    assert.equal(fs.readFileSync(file, 'utf8'), changedSettings);
    const stale = write({ sample: 0, auditRevision: SAMPLE_AUDIT_REVISION - 1 });
    const staleResume = run(...resume);
    assert.equal(staleResume.status, 1, staleResume.stderr);
    assert.match(staleResume.stderr, /different audit key\. Start a new --out file/);
    assert.equal(fs.readFileSync(file, 'utf8'), stale);

    const choiceVerification = { version: CHOICE_VERIFICATION_VERSION, requests: [], reasons: ['choice verification trial limit'] };
    const parityVerification = { status: 'incomplete', reason: 'diagnostic needs an unloaded Showdown module' };
    const audited = { ...first, verification: { oracle: true, choiceLimit: 32, choiceVersion: CHOICE_VERIFICATION_VERSION } };
    const duplicate = path.join(dir, 'duplicate.jsonl');
    fs.writeFileSync(file, JSON.stringify({ ...audited, choiceVerification, parityVerification }) + '\n');
    fs.writeFileSync(duplicate, JSON.stringify(audited) + '\n');
    const repeated = run('--sample-report', `${file},${duplicate}`);
    assert.equal(repeated.status, 2, repeated.stderr);
    assert.match(repeated.stdout, /^Total  1 witnesses/m);
    assert.match(repeated.stdout, /^Parity verification incomplete \(diagnostic needs an unloaded Showdown module\)/m);
    assert.match(repeated.stdout, /^Choice verification incomplete, .*choice verification trial limit/m);

    write({});
    fs.appendFileSync(file, [
      { ...first, sample: 2, simulatorFingerprint: null, previewMode: 'full', choiceVerification },
      { ...first, sample: 3, previewMode: 'full-after-late-load', choiceVerification },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const separate = run('--sample-report', file);
    assert.equal(separate.status, 1, separate.stderr);
    assert.match(separate.stdout, /^Total  2 witnesses/m);
    assert.match(separate.stdout, /^Choice verification \(rows without a simulator fingerprint\) incomplete/m);
    assert.match(separate.stdout, /^Rows after a late module load  0 late module loads$/m);

    write({ previewMode: 'full-after-late-load', lateLoads: 1, lateModules: ['helper.json'], parityVerification: { status: 'incomplete', reason: 'late load' } });
    const incomplete = run('--sample-report', file);
    assert.equal(incomplete.status, 1, incomplete.stderr);
    assert.match(incomplete.stderr, /Saved audit rejected \(1 late module load\): helper\.json/);
    assert.match(incomplete.stdout, /^Rows after a late module load  1 late module load$/m);
    assert.doesNotMatch(incomplete.stdout, /^Parity verification .* \(late load\)/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
checkSamplePooling();
console.log('PASS: sample reports pool matching rows and resume checks the case node limit before writing.');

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

// Each pair permits every value, but only one triple completes the cycle.
// A second example distinguishes point budgets and keyed rows independently.
function checkFlatProfiles() {
  const pair = entries => {
    const table = new Uint8Array(SPAN * SPAN);
    for (const [a, b] of entries) table[a * SPAN + b] = 1;
    return table;
  };
  const kn = freshKnowledge({}, false);
  const values = [0, 1, 31, 32];
  for (const s of FLAT) {
    kn.dom[s].fill(0);
    for (const v of values) kn.dom[s][v] = 1;
  }
  const equal = pair(values.map(x => [x, x]));
  kn.ties = { 'atk|spa': equal, 'spa|spe': equal, 'atk|spe': pair([[0, 0], [1, 31], [31, 32], [32, 1]]) };
  const sup = supported([0], kn.dom, kn.ties);
  for (const s of FLAT) assert.deepEqual(aliveOf(sup.dom[s]), [0]);
  assert.deepEqual(aliveOf(kn.dom.spe), values);

  const keys = [2, 3, 4, 5].map(hp => keyOf(hp, 0, 0));
  kn.keys.fill(0);
  kn.ties = { atk: newTie(), 'spe|spa': pair([[32, 1], [31, 1], [0, 0]]) };
  for (const k of keys) {
    kn.keys[k] = 1;
    kn.ties.atk.set([1 << 31, 1], 2 * k);
  }
  const row = new Uint32Array(2 * SPAN);
  row[2 * 31 + 1] = 1;
  row[2 * 32] = 1 << 31;
  narrowKeyedPair(kn, 'atk|spe', [{ keys: keys.slice(1), table: row }]);
  const all = keys.flatMap(k => values.flatMap(atk => values.flatMap(spa =>
    values.map(spe => ({ hp: KEY_HP[k], def: 0, spd: 0, atk, spa, spe })))));
  for (const spent of [false, true]) {
    const copy = unpackKnowledge(packKnowledge(kn));
    copy.spent = spent;
    const legal = all.filter(e => containsSpread(copy, e));
    assert(legal.length);
    assert.equal(spreadsLeft(copy), legal.length);
    const { values: seen } = valuesOfKnowledge(copy);
    const summary = summarise(copy);
    for (const s of STAT_IDS) {
      const expected = [...new Set(legal.map(e => e[s]))].sort((a, b) => a - b);
      assert.deepEqual(aliveOf(seen[s]), expected);
      assert.equal(summary.stats[s].count, expected.length);
    }
    const nearest = closestSpread(copy, all[0]);
    assert(legal.some(e => STAT_IDS.every(s => e[s] === nearest[s])));
    tighten(copy);
    assert.deepEqual(all.filter(e => containsSpread(copy, e)), legal);
    assert.equal(tighten(copy), false);
  }
}

// Two partners can each support a focal key while requiring different
// focal Attacks. Exchange the end groups without changing their point budgets.
// A partner reads its focal Pokemon's Attack and Speed together and
// differently at its two keys: which partner key a focal Attack meets decides
// the partner's room for Speed, and the focal key the partner's Attack. Only a
// keyed pair tie holds the exact support; it keeps every spread a partner
// completes, and counting, membership, packing and tightening agree on it.
function checkKeyedPairTies() {
  const range = (lo, hi) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  const words = values => values.reduce(([lo, hi], v) => (v < 32 ? [(lo | (1 << v)) >>> 0, hi] : [lo, 1]), [0, 0]);
  const values = range(0, 12);
  const know = keys => {
    const kn = freshKnowledge({}, false);
    kn.keys.fill(0);
    for (const k of keys) kn.keys[k] = 1;
    for (const stat of FLAT) kn.dom[stat].fill(0);
    for (const v of values) { kn.dom.atk[v] = 1; kn.dom.spe[v] = 1; }
    kn.dom.spa[0] = 1;
    return kn;
  };
  const focalKeys = [keyOf(0, 0, 0), keyOf(1, 0, 0)];
  const partnerKeys = [keyOf(20, 20, 16), keyOf(20, 20, 22)];
  const focalHits = { [partnerKeys[0]]: range(0, 2), [partnerKeys[1]]: range(3, 8) };
  const partnerHits = { [focalKeys[0]]: [0], [focalKeys[1]]: [3] };
  const speeds = range(0, 32);
  const orders = [{ fast: 'p2:0', slow: 'p1:0', tf: speeds, ts: speeds, strict: true }];
  const joints = [
    { attacker: 'p1:0', defender: 'p2:0', stat: 'atk', rows: partnerKeys.map(k => [k, ...words(focalHits[k])]) },
    { attacker: 'p2:0', defender: 'p1:0', stat: 'atk', rows: focalKeys.map(k => [k, ...words(partnerHits[k])]) },
  ];
  const spreads = keys => keys.flatMap(k => values.flatMap(atk => values.map(spe => ({ k, atk, spe }))))
    .filter(s => s.atk + s.spe <= BUDGET - KEY_SUM[s.k]);
  const evs = s => ({ hp: KEY_HP[s.k], def: KEY_DEF[s.k], spd: KEY_SPD[s.k], atk: s.atk, spa: 0, spe: s.spe });
  const meets = (a, b) => focalHits[b.k].includes(a.atk) && partnerHits[a.k].includes(b.atk) && b.spe > a.spe;
  const focal = know(focalKeys);
  const partner = know(partnerKeys);
  const all = spreads(focalKeys);
  const partners = spreads(partnerKeys);
  const real = all.filter(a => partners.some(b => meets(a, b)));
  applyJoints(new Map([['p1:0', focal], ['p2:0', partner]]), indexJoints(joints), orders);
  checkReach(focal, evs(real[0]));
  tighten(focal);
  assert.deepEqual(Object.keys(focal.ties[KEYED] || {}), ['atk|spe']);
  const unkeyed = { ...focal, ties: { ...focal.ties, [KEYED]: undefined } };
  assert(spreadsLeft(unkeyed) > real.length, 'the fixture no longer needs a keyed pair tie');
  const round = unpackKnowledge(JSON.parse(JSON.stringify(packKnowledge(focal))));
  for (const kn of [focal, round]) {
    assert.equal(spreadsLeft(kn), real.length);
    assert.deepEqual(all.filter(s => containsSpread(kn, evs(s))), real);
    assert(containsSpread(kn, closestSpread(kn, evs({ k: focalKeys[1], atk: 8, spe: 3 }))));
  }
}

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
    applyStarProofs(proofs, work);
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
    assert.deepEqual(reverse.keys, [full.keys[0], full.keys[1], partnerKeys]);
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
  const partial = run(tieOrder, { planes: 3 });
  assert.equal(partial.work.capped, 'planes');
  assert.deepEqual(partial.keys, [focalKeys.slice(1), partnerKeys, partnerKeys]);
  // The cheap fixture cannot allocate a full-sized tie at this cap. With
  // enough key budget the completed middle group excludes Attack 2 there.
  assert.equal(partial.attackTie, undefined);
  const partialPaid = run(tieOrder, { planes: 3, keys: keyBudget + KEYS });
  assert.deepEqual(partialPaid.focalAttack, [1, 2]);
  assert(tieHas(partialPaid.attackTie, focalKeys[1], 1));
  assert(!tieHas(partialPaid.attackTie, focalKeys[1], 2));
  assert(tieHas(partialPaid.attackTie, focalKeys[2], 1));
  assert(tieHas(partialPaid.attackTie, focalKeys[2], 2));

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
  assert.equal(allocation.work.keys, publication - 2 - KEYS - 2 * (FLAT.length + 1));
  assert.deepEqual(allocation.keys, tied.keys);
  assert.deepEqual(allocation.focalAttack, [1, 2]);
  assert.deepEqual(allocation.keys[0].map(k => allocation.focalAttack.filter(attack => tieHas(allocation.attackTie, k, attack))), attackByKey);

  const later = run(tieOrder, { classes: reverseClasses }, focal => {
    focal.keys[focalKeys[1]] = 0;
    focal.ties.atk = newTie();
    focal.ties.atk.set(mask(1), 2 * focalKeys[2]);
  });
  assert.deepEqual(later.keys[0], [focalKeys[2]]);
  assert(!tieHas(later.attackTie, focalKeys[2], 1));
  assert(!tieHas(later.attackTie, focalKeys[2], 2));

  // Both key groups share the same arm masks, which allow (1, 1) and (2, 2).
  // Only the wider group has room for (2, 2). The scan fits in the flat
  // budget, but there is no work left for the full projection.
  const wider = keyOf(30, 30, 2);
  const narrower = keyOf(30, 30, 3);
  const [partnerKey] = partnerKeys;
  const attackRow = { attacker: 'p1:0', defender: 'p2:0', stat: 'atk' };
  const matchedRows = partnerKeys.map((k, i) => [k, ...mask(i + 1)]);
  const ordinaryRows = [
    { ...attackRow, rows: matchedRows },
    { ...attackRow, stat: 'spa', rows: matchedRows },
  ];
  const pairRow = { ...attackRow, rows: [[partnerKey, 6, 0]], pairRows: [['spa', [[partnerKey, [1, 2, 2, 4]]]]] };
  for (const [keys, rows] of [[[partnerKey], [pairRow]], [partnerKeys, ordinaryRows]]) {
    const focal = knowledge([wider, narrower]);
    focal.dom.spa.set(focal.dom.atk);
    const arms = [
      { partner: knowledge(keys), outgoing: indexJoints(rows), incoming: [], rules: [] },
      { partner: knowledge([partnerKey]), incoming: [], rules: [],
        outgoing: indexJoints([{ ...attackRow, defender: 'p2:1', rows: [[partnerKey, 6, 0]] }]) },
    ];
    const work = { star: true, keys: 2 * KEYS + keyBudget, classes, flat: 2 * FLAT.length * SPAN + 17,
      planes: 100, profiles: 100, 'speed tests': 0 };
    const proofs = [];
    applyStar(focal, arms, work, proofs);
    assert.equal(work.capped, 'flat');
    assert.equal(work.phase, 'focal projection');
    assert.deepEqual(aliveOf(focal.keys), [wider, narrower]);
    const keysLeft = work.keys;
    applyStarProofs(proofs, work);
    assert.equal(work.keys, keysLeft - 2 * FLAT.length - 2 * (KEYS + 1));
    assert.deepEqual(aliveOf(focal.keys), [wider, narrower]);
    for (const stat of ['atk', 'spa']) {
      assert(tieHas(focal.ties[stat], narrower, 1));
      assert(!tieHas(focal.ties[stat], narrower, 2));
      assert(tieHas(focal.ties[stat], wider, 1));
      assert(tieHas(focal.ties[stat], wider, 2));
    }
  }
  console.log('PASS: complete damage stars preserve their key budget and cutoff results preserve all full-scan keys.');
}

{
  const a = 'p1:0', b = 'p2:0', c = 'p2:1';
  const zero = keyOf(0, 0, 0), one = keyOf(1, 0, 0);
  const knowledge = () => {
    const map = new Map([a, b, c].map(id => [id, freshKnowledge({}, false)]));
    for (const [id, kn] of map) {
      kn.keys.fill(0);
      kn.keys[zero] = kn.keys[one] = 1;
      for (const stat of FLAT) kn.dom[stat].fill(0);
      kn.dom.atk.set([1, 1], id === c ? 31 : 0);
      kn.dom.spa[0] = 1;
      kn.dom.spe.set([1, 1]);
    }
    const partner = map.get(b);
    partner.ties.spe = newTie();
    partner.ties.spe[2 * zero] = 1;
    partner.ties.spe[2 * one] = 2;
    return map;
  };
  const speeds = Array.from({ length: SPAN }, (_, sp) => sp);
  const orders = [{ fast: b, slow: a, tf: speeds, ts: speeds }];
  const direct = { attacker: a, defender: b, stat: 'atk', rows: [[zero, 1, 0], [one, 2, 0]] };
  const toA = { attacker: c, defender: a, stat: 'atk', rows: [[zero, 2 ** 31, 0], [one, 0, 1]] };
  const toB = { ...toA, defender: b };
  const linked = knowledge();
  assert.deepEqual([...projectSharedAttacks(linked, [direct, toA, toB], orders)], [a]);
  assert.ok(containsSpread(linked.get(a), { hp: 0, atk: 0, spe: 0 }));
  assert.ok(containsSpread(linked.get(a), { hp: 1, atk: 1, spe: 1 }));
  assert.ok(!containsSpread(linked.get(a), { hp: 0, atk: 1, spe: 0 }));
  assert.ok(!containsSpread(linked.get(a), { hp: 0, atk: 0, spe: 1 }));
  const unread = knowledge();
  projectSharedAttacks(unread, [direct, { ...toA, rows: [toA.rows[1]] }, toB], orders);
  assert.ok(containsSpread(unread.get(a), { hp: 0, atk: 1, spe: 1 }));
  // With no Speed rule between the defenders, the damage cycle still binds.
  const unordered = knowledge();
  assert.deepEqual([...projectSharedAttacks(unordered, [direct, toA, toB], [])], [a]);
  assert.ok(!containsSpread(unordered.get(a), { hp: 0, atk: 1, spe: 0 }));
  assert.ok(containsSpread(unordered.get(a), { hp: 0, atk: 0, spe: 1 }));
  // With no hit between the defenders, their Speed rule closes the cycle.
  const raced = knowledge();
  assert.deepEqual([...projectSharedAttacks(raced, [toA, toB], orders)], [a]);
  assert.ok(!containsSpread(raced.get(a), { hp: 0, atk: 1, spe: 1 }));
  assert.ok(containsSpread(raced.get(a), { hp: 0, atk: 1, spe: 0 }));
  assert.ok(containsSpread(raced.get(a), { hp: 1, atk: 0, spe: 1 }));
  console.log('PASS: shared-attacker projections require one witness value and preserve missing rows.');
}

// A hit on a known Pokemon can read two of the attacker's fields together
// (power from its HP); the known one pins its partner without being written.
{
  const u = 'p1:0', k = 'p2:0';
  const zero = keyOf(0, 0, 0), one = keyOf(1, 0, 0);
  const unknown = freshKnowledge({}, false);
  unknown.keys.fill(0);
  unknown.keys[zero] = unknown.keys[one] = 1;
  for (const stat of FLAT) unknown.dom[stat].fill(0);
  unknown.dom.atk[0] = unknown.dom.spe[0] = 1;
  unknown.dom.spa.set([1, 1]);
  const known = freshKnowledge({ evs: {} }, true);
  const state = () => JSON.stringify([[...known.keys], FLAT.map(s => [...known.dom[s]]), known.ties]);
  const before = state();
  applyJoints(new Map([[u, unknown], [k, known]]), indexJoints([
    { attacker: u, defender: k, stat: 'hp', rows: [[zero, 3, 0]] },
    { attacker: u, defender: k, stat: 'spa', rows: [[zero, 3, 0]], pairRows: [['hp', [[zero, [0, 1, 1, 2]]]]] },
  ]));
  assert.ok(containsSpread(unknown, { hp: 0, spa: 0 }) && containsSpread(unknown, { hp: 1, spa: 1 }));
  assert.ok(!containsSpread(unknown, { hp: 0, spa: 1 }) && !containsSpread(unknown, { hp: 1, spa: 0 }));
  assert.equal(state(), before);
  console.log('PASS: links to a known Pokemon narrow its partner jointly and leave it unwritten.');
}

// One attack is paired with Speed while the other only spends points.
// Check every spread against the original relation, with gaps in both
// domains, ties on the upper bit and an endpoint in a gap.
for (const [free, linked] of [['atk', 'spa'], ['spa', 'atk']]) {
  const A = freshKnowledge({}, false);
  const B = freshKnowledge({ evs: {} }, true);
  const zero = keyOf(0, 0, 0);
  const hp = 12;
  const values = [0, 2, 7, 17, 31, 32];
  const pairs = new Map([[0, [32]], [2, [7, 31]], [7, [2, 17]], [31, [0, 7]], [32, [2, 32]]]);
  const table = [...pairs].flatMap(([v, row]) => [v, row.reduce((mask, w) => mask + 2 ** w, 0)]);
  A.keys.fill(0);
  A.keys[keyOf(hp, 0, 0)] = 1;
  for (const stat of FLAT) {
    A.dom[stat].fill(0);
    for (const v of values) A.dom[stat][v] = 1;
  }
  A.dom[free][0] = 0;
  const hit = { attacker: 'p1:0', defender: 'p2:0', rows: [[zero, 0xffffffff, 1]] };
  applyJoints(new Map([['p1:0', A], ['p2:0', B]]), indexJoints([
    { ...hit, stat: linked, pairRows: [['spe', [[zero, table]]]] },
    { ...hit, stat: free },
  ]));
  for (const x of values) for (const y of values) for (const spe of values) {
    const expected = x > 0 && hp + x + y + spe <= BUDGET && !!pairs.get(y)?.includes(spe);
    assert.equal(containsSpread(A, { hp, [free]: x, [linked]: y, spe }), expected, `${free}=${x}, ${linked}=${y}, spe=${spe}`);
  }
}

// A pair search joins a class to the partner's row profile and each profile's
// Speeds. Two of B's keys share a row profile: only the later one has room to
// outspeed A at 3, so A keeps 3 only through that profile's union. B's tight
// key reads A's higher Attack and leaves A no room to be slower than it.
{
  const a = 'p1:0', b = 'p2:0';
  const narrow = keyOf(30, 32, 2), wide = keyOf(32, 30, 0), tight = keyOf(32, 32, 2);
  const make = (keys, speeds) => {
    const kn = freshKnowledge({}, false);
    kn.keys.fill(0);
    for (const k of keys) kn.keys[k] = 1;
    for (const stat of FLAT) kn.dom[stat].fill(0);
    kn.dom.atk.set([1, 1]);
    kn.dom.spa[0] = 1;
    kn.dom.spe.fill(1, 0, speeds);
    return kn;
  };
  const A = make([keyOf(32, 31, 0)], 5);
  const B = make([narrow, wide, tight], 5);
  B.dom.atk[1] = 0;
  const speeds = Array.from({ length: SPAN }, (_, sp) => sp);
  applyJoints(new Map([[a, A], [b, B]]), indexJoints([
    { attacker: a, defender: b, stat: 'atk', rows: [[narrow, 1, 0], [wide, 1, 0], [tight, 2, 0]] },
  ]), [{ fast: b, slow: a, tf: speeds, ts: speeds, strict: true }]);
  assert.deepEqual(aliveOf(B.keys), [narrow, wide]);
  assert.deepEqual([aliveOf(A.dom.atk), aliveOf(A.dom.spe), aliveOf(B.dom.spe)], [[0], [0, 1, 2, 3], [1, 2, 3, 4]]);
  // Exercise both directions of the relation, including the separate
  // word for value 32. The two rows differ only outside the live domain.
  for (const [fast, slow] of [[a, b], [b, a]]) {
    const keys = [keyOf(1, 0, 0), keyOf(0, 1, 0)];
    const first = make(keys, SPAN), second = make(keys, SPAN);
    for (const kn of [first, second]) {
      kn.dom.atk[1] = 0;
      kn.dom.spe.fill(0, 0, 31);
    }
    const pair = new Map([[a, first], [b, second]]);
    applyJoints(pair, indexJoints([
      { attacker: a, defender: b, stat: 'atk', rows: [[keys[0], 1, 0], [keys[1], 3, 1]] },
    ]), [{ fast, slow, tf: speeds, ts: speeds, strict: true }]);
    assert.deepEqual(aliveOf(pair.get(fast).dom.spe), [32]);
    assert.deepEqual(aliveOf(pair.get(slow).dom.spe), [31]);
    for (const kn of pair.values()) assert.deepEqual(aliveOf(kn.keys), keys.slice().sort((x, y) => x - y));
  }
  console.log('PASS: a pair search keeps exactly the classes and Speeds some partner profile allows.');
}

// Stand-ins fill empty slots from the simulator's priority, including a hook,
// and a move the log already showed neither repeats nor spends that bracket.
function checkPriorityStandIns(dex, formatid) {
  assert.deepEqual(priorityHookFailures(dex), []);
  const bad = classifyPriorityHook(function onModifyPriority(priority, pokemon) {
    if (pokemon.volatiles.quirk) return priority + 1;
  });
  assert.deepEqual(bad.unclassified, ['volatiles', 'quirk']);
  const gale = classifyPriorityHook(dex.abilities.get('galewings').onModifyPriority);
  const glide = classifyPriorityHook(dex.moves.get('grassyglide').onModifyPriority);
  assert.equal(gale.hp, true);
  assert.equal(gale.unclassified.length, 0);
  assert.deepEqual(glide.terrains, ['grassyterrain']);
  assert.equal(glide.grounded, true);

  const readPriority = (species, ability, move, alter) => {
    const member = (name, abilityName) => ({ name, species: name, ability: abilityName, moves: ['Splash'], level: 50 });
    const battle = new Battle({
      formatid,
      p1: { name: 'P1', team: Teams.pack([member(species, ability), member('Snorlax', 'Immunity'), member('Magikarp', 'Swift Swim'), member('Caterpie', 'Shield Dust')]) },
      p2: { name: 'P2', team: Teams.pack([member('Snorlax', 'Immunity'), member('Magikarp', 'Swift Swim'), member('Caterpie', 'Shield Dust'), member('Wobbuffet', 'Shadow Tag')]) },
    });
    try {
      battle.choose('p1', 'team 1234');
      battle.choose('p2', 'team 1234');
      const pokemon = battle.p1.active[0];
      pokemon.ability = ability.toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (alter) alter(battle, pokemon);
      const active = battle.dex.getActiveMove(move);
      let priority = battle.dex.moves.get(move).priority;
      priority = battle.singleEvent('ModifyPriority', active, null, pokemon, null, null, priority);
      priority = battle.runEvent('ModifyPriority', pokemon, null, active, priority);
      return priority;
    } finally {
      battle.destroy();
    }
  };
  assert.equal(readPriority('Whimsicott', 'Prankster', 'Charm'), 1);
  assert.equal(readPriority('Whimsicott', 'Infiltrator', 'Charm'), 0);
  assert.equal(readPriority('Talonflame', 'Gale Wings', 'Acrobatics'), 1);
  assert.equal(readPriority('Talonflame', 'Gale Wings', 'Acrobatics', (battle, pokemon) => { pokemon.hp = pokemon.maxhp - 1; }), 0);
  assert.equal(readPriority('Comfey', 'Triage', 'Draining Kiss'), 3);
  assert.equal(readPriority('Rillaboom', 'Overgrow', 'Grassy Glide'), 0);
  assert.equal(readPriority('Rillaboom', 'Overgrow', 'Grassy Glide', (battle, pokemon) => { battle.field.terrain = 'grassyterrain'; }), 1);
  console.log('PASS: every onModifyPriority hook is classified, and a battle is what gives its priority.');

  const sheet = (species, ...used) => {
    const lines = [`|poke|p1|${species}, L50`, `|switch|p1a: ${species}|${species}, L50|100/100`];
    for (const move of used) lines.push(`|move|p1a: ${species}|${move}|p1a: ${species}`);
    return setsFromLog(lines, 'p1', formatid, { standIn: true }).sets[0];
  };
  const snorlax = sheet('Snorlax');
  assert.deepEqual(snorlax.moves, ['Belch', 'Helping Hand', 'Endure', 'Focus Punch']);
  assert.equal(Object.hasOwn(snorlax.boxes, 'standIn'), false);
  const shown = sheet('Snorlax', 'Belch');
  assert.deepEqual(shown.boxes.standIns, ['Helping Hand', 'Endure', 'Focus Punch']);
  assert.equal(shown.moves.length, 4);
  console.log('PASS: a shown stand-in leaves its bracket covered and the next one fills the slot.');

  const whim = sheet('Whimsicott');
  assert.equal(whim.moves[0], 'Beat Up');
  assert.equal(whim.moves.length, whim.boxes.standIns.length);
  assert.ok(whim.boxes.standIns.some(move => dex.moves.get(move).priority < 0));
  const boosted = whim.boxes.standIns.filter(move => readPriority('Whimsicott', 'Prankster', move) === 1
    && readPriority('Whimsicott', 'Infiltrator', move) === 0);
  assert.equal(boosted.length, 1);
  const withBeatUp = sheet('Whimsicott', 'Beat Up');
  assert.equal(withBeatUp.moves.length, whim.moves.length);
  assert.ok(!withBeatUp.boxes.standIns.includes('Beat Up'));
  assert.ok(withBeatUp.boxes.standIns.some(move => readPriority('Whimsicott', 'Prankster', move) === 1));
  // Charm is priority 0 only without Prankster: a Prankster Whimsicott that
  // showed it still needs a priority-0 choice.
  const withCharm = sheet('Whimsicott', 'Charm');
  assert.equal(withCharm.boxes.standIns[0], 'Beat Up');
  console.log('PASS: a Prankster status move fills a closed slot between priority 0 and Fake Out, and covers priority 0 only where it has it.');

  const rilla = sheet('Rillaboom');
  assert.ok(rilla.moves.includes('Fake Out') && rilla.moves.includes('Endure'));
  const shifting = rilla.boxes.standIns.filter(move => readPriority('Rillaboom', 'Overgrow', move) === 0
    && readPriority('Rillaboom', 'Overgrow', move, (battle, pokemon) => { battle.field.terrain = 'grassyterrain'; }) === 1);
  assert.equal(shifting.length, 1);
  assert.ok(rilla.moves.includes('Focus Punch'));
  // Grassy Glide shown leaves priority 0 open in Grassy Terrain.
  assert.deepEqual(sheet('Rillaboom', 'Grassy Glide').boxes.standIns, ['Assurance', 'Endure', 'Fake Out', 'Focus Punch']);
  // A choice Throat Chop refused without naming it was a move Throat Chop
  // refuses: the simulator says which, and one takes a slot unless one is shown.
  const refused = (species, ...used) => setsFromLog([`|poke|p1|${species}, L50`, `|switch|p1a: ${species}|${species}, L50|100/100`,
    ...used.map(move => `|move|p1a: ${species}|${move}|p1a: ${species}`), `|cant|p1a: ${species}|move: Throat Chop`], 'p1', formatid, { standIn: true }).sets[0];
  const chopped = refused('Primarina', 'Calm Mind').boxes.standIns;
  assert.ok(dex.moves.get(chopped[0]).flags.sound && dex.moves.get(chopped[0]).priority === 0);
  assert.ok(!refused('Primarina', 'Calm Mind', 'Hyper Voice').boxes.standIns.some(move => dex.moves.get(move).flags.sound));
  // A frozen Pokemon's unseen choice was no move that thaws it.
  const frozen = (...used) => setsFromLog(['|poke|p1|Incineroar, L50', '|switch|p1a: Incineroar|Incineroar, L50|100/100',
    ...used.map(move => `|move|p1a: Incineroar|${move}|p2a: Snorlax`), '|cant|p1a: Incineroar|frz'], 'p1', formatid, { standIn: true }).sets[0];
  const thawless = frozen('Flare Blitz').boxes.standIns;
  assert.ok(!dex.moves.get(thawless[0]).flags.defrost && dex.moves.get(thawless[0]).priority === 0);
  assert.ok(!frozen('Flare Blitz', 'Darkest Lariat').boxes.standIns.includes(thawless[0]));
  console.log('PASS: a choice a condition refused unnamed gets a stand-in that condition refuses.');
  // A move another called from its user's own slots is the user's (Sleep
  // Talk); one called from anywhere (Metronome) is not.
  const called = (caller, species) => setsFromLog([`|poke|p1|${species}, L50`, `|switch|p1a: ${species}|${species}, L50|100/100`,
    `|move|p1a: ${species}|${caller}|p1a: ${species}`, `|move|p1a: ${species}|Wave Crash|p2a: Snorlax|[from] move: ${caller}`], 'p1', formatid).sets[0].moves;
  assert.ok(called('Sleep Talk', 'Dondozo').includes('Wave Crash'));
  assert.ok(!called('Metronome', 'Clefable').includes('Wave Crash'));
  console.log('PASS: a move Sleep Talk called is its user\'s own; one Metronome called is not.');
  // A move a foe's condition refused by name is the foe's own when the
  // simulator refuses it only for a foe that knows it (Imprison), not when
  // the refused Pokemon carries the condition (Heal Block).
  const imprisoned = (effect) => setsFromLog(['|poke|p1|Indeedee-F, L50', '|poke|p2|Farigiraf, L50',
    '|switch|p1a: Indeedee|Indeedee-F, L50|100/100', '|switch|p2a: Farigiraf|Farigiraf, L50|100/100',
    '|move|p2a: Farigiraf|Imprison|p2a: Farigiraf', `|-start|p2a: Farigiraf|${effect}`,
    `|cant|p1a: Indeedee|${effect}|Trick Room`], 'p2', formatid, { standIn: true }).sets[0];
  // Read, not a stand-in: every bracket's stand-in can be Trick Room too.
  const readMoves = set => set.moves.filter(move => !(set.boxes.standIns || []).includes(move));
  assert.ok(readMoves(imprisoned('move: Imprison')).includes('Trick Room'));
  assert.ok(!readMoves(imprisoned('move: Heal Block')).includes('Trick Room'));
  console.log('PASS: a move refused by a foe\'s condition that needs the foe to know it is the foe\'s.');
  const talon = sheet('Talonflame');
  assert.deepEqual(talon.moves, ['Blaze Kick', 'Endure', 'Upper Hand', 'Feint', 'Quick Attack', 'Whirlwind']);
  const grim = sheet('Grimmsnarl');
  assert.deepEqual(grim.moves, ['Assurance', 'Endure', 'Fake Out', 'Sucker Punch', 'Focus Punch']);
  // Two moves shown leave two slots, and a positive bracket does not take
  // the one below every action: a faster Pokemon knocked out first.
  assert.ok(sheet('Gardevoir', 'Hyper Voice', 'Psychic').moves.includes('Trick Room'));
  for (const move of sheet('Comfey').boxes.standIns) {
    assert.ok(!['sound', 'heal', 'charge', 'recharge', 'gravity'].some(flag => dex.moves.get(move).flags[flag]));
  }
  console.log('PASS: every bracket gets a stand-in, a hook\'s too, and a filtered move stays out.');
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

async function checkIndependentClosedProof(dex, formatid) {
  const member = (species, ability, moves = ['Protect'], evs = {}, item = '') =>
    ({ species, ability, moves, evs, item, nature: 'Serious', level: 50 });
  const attacker = member('Dragonite', 'Inner Focus', ['Dragon Claw', 'Celebrate'], { atk: 32 }, 'Sitrus Berry');
  const defender = member('Umbreon', 'Inner Focus', ['Celebrate', 'Quick Attack']);
  const partner = member('Snorlax', 'Immunity');
  const bench = [member('Raichu', 'Static'), member('Gengar', 'Cursed Body'),
    member('Torkoal', 'Shell Armor'), member('Pelipper', 'Keen Eye')];
  const teams = [[defender, partner, ...bench], [attacker, partner, ...bench]];
  const inputLog = [
    `>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
    ...teams.map((team, i) => `>player p${i + 1} ${JSON.stringify({ name: i === 0 ? 'One' : 'Two', team: Teams.pack(team) })}`),
    '>p1 team 1234', '>p2 team 1234',
    ...['nocrit', 'maxdmg'].map(rule => armLine(parseSpec(`${rule} p2:dragonite dragonclaw p1:umbreon`))),
    '>p1 move 1, move 1', '>p2 move 1 1, move 1',
    armLine(parseSpec('nocrit p1:umbreon quickattack p2:dragonite')),
    '>p1 move 2 1, move 1', '>p2 move 2, move 1',
  ];
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
  let observed;
  try {
    await stream.write(inputLog.join('\n'));
    observed = battleLines(extractChannelMessages(stream.battle.log.join('\n'), [1])[1]);
  } finally {
    stream.destroy();
    await drain;
  }
  assert(observed.some(line => line.startsWith('|-damage|p1a: Umbreon|')));
  assert(observed.some(line => line.startsWith('|-damage|p2a: Dragonite|')));
  assert(!observed.some(line => line.includes('Sitrus Berry')));

  const knowledge = new Map(teams.flatMap((team, s) => team.map((set, i) =>
    [`p${s + 1}:${i}`, freshKnowledge(set, set !== attacker, false, dex)])));
  const hidden = { 'p2:0': { items: ['Sitrus Berry', ''] } };
  const options = { inputLog, observed, channel: 1, knowledge };
  const closed = async cache => {
    clearCensus();
    const pass = await evidencePass({ ...options, cache, hidden, record: true });
    assert.equal(pass.cutoff, null);
    assert(takeCensus().counts['dry questions an unshown item or ability was asked on and answered otherwise'] > 0);
    assert(pass.events.some(event => event.turn === 1 && event.cuts.some(cut => cut.id === 'p2:0')),
      'the independent first-hit proof should survive the unresolved item check in turn two');
    return pass.recs.find(r => r.id === 'p2:0');
  };
  const cold = await closed(new Map());
  const cache = new Map();
  await evidencePass({ ...options, cache });
  assert.deepEqual(await closed(cache), cold, 'an open pass must not prime a closed pass\'s dry answers');
  const { keys, flat, ties } = cold;
  const attackerKnowledge = knowledge.get('p2:0');
  intersectKnowledge(attackerKnowledge, keys, flat, ties);
  assert(containsSpread(attackerKnowledge, attacker.evs, attacker.nature));
  assert.equal(flat.atk[0], 0, 'the independent first-hit proof should rule out zero Attack investment');
  console.log('PASS: a closed-sheet dry question leaves an independent hit proof intact.');
}

async function checkClosedMovePreparation(dex, formatid) {
  const member = (species, ability, moves = ['Protect'], evs = {}) =>
    ({ species, ability, moves, evs, nature: 'Serious', level: 50 });
  const attacker = member('Sylveon', 'Pixilate', ['Hyper Beam'], { spa: 32 });
  const defender = member('Snorlax', 'Immunity', ['Celebrate']);
  const partner = member('Umbreon', 'Inner Focus');
  const bench = [member('Raichu', 'Static'), member('Gengar', 'Cursed Body'),
    member('Torkoal', 'Shell Armor'), member('Pelipper', 'Keen Eye')];
  const teams = [[defender, partner, ...bench], [attacker, partner, ...bench]];
  const inputLog = [
    `>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
    ...teams.map((team, i) => `>player p${i + 1} ${JSON.stringify({ name: i === 0 ? 'One' : 'Two', team: Teams.pack(team) })}`),
    '>p1 team 1234', '>p2 team 1234',
    ...['hit', 'nocrit', 'maxdmg'].map(rule => armLine(parseSpec(`${rule} p2:sylveon hyperbeam p1:snorlax`))),
    '>p1 move 1, move 1', '>p2 move 1 1, move 1',
  ];
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
  let observed;
  try {
    await stream.write(inputLog.join('\n'));
    observed = battleLines(extractChannelMessages(stream.battle.log.join('\n'), [1])[1]);
  } finally {
    stream.destroy();
    await drain;
  }
  assert(observed.some(line => line.startsWith('|-damage|p1a: Snorlax|')));
  const knowledge = new Map(teams.flatMap((team, s) => team.map((set, i) =>
    [`p${s + 1}:${i}`, freshKnowledge(set, set !== attacker, false, dex)])));
  const hidden = { 'p2:0': { abilities: ['Pixilate', 'Cute Charm'] } };
  // Check every alternative's rows against the assignment that stands for it.
  const verify = process.env.ENCOREABLE_VERIFY_HIDDEN;
  process.env.ENCOREABLE_VERIFY_HIDDEN = '1';
  let pass;
  try {
    pass = await evidencePass({ inputLog, observed, channel: 1, knowledge, cache: new Map(), hidden, natureHits: true });
  } finally {
    if (verify === undefined) delete process.env.ENCOREABLE_VERIFY_HIDDEN;
    else process.env.ENCOREABLE_VERIFY_HIDDEN = verify;
  }
  assert.equal(pass.cutoff, null);
  const { keys, flat, ties } = pass.recs.find(r => r.id === 'p2:0');
  const domain = knowledge.get('p2:0');
  intersectKnowledge(domain, keys, flat, ties);
  assert(containsSpread(domain, attacker.evs, attacker.nature));
  assert.equal(flat.spa[0], 0, 'both move preparations together rule out zero Special Attack');
  console.log('PASS: closed hit rows include both hidden move preparations.');
}

// Torrent reads its holder's HP. At 33% shown, a spread one HP Stat Point
// lower is at a third and boosted, and the replayed move preparation must
// not read that hit at the rebuild's HP alone.
async function checkClosedMovePreparationHp(dex, formatid) {
  const member = (species, ability, moves, evs = {}, nature = 'Serious') =>
    ({ species, ability, moves, evs, nature, level: 50 });
  const attacker = member('Feraligatr', 'Torrent', ['Scald', 'Swords Dance'], { hp: 1, spa: 32 }, 'Modest');
  const bench = [member('Raichu', 'Static', ['Protect']), member('Torkoal', 'Shell Armor', ['Protect']),
    member('Pelipper', 'Keen Eye', ['Protect']), member('Arcanine', 'Intimidate', ['Protect'])];
  const own = [member('Snorlax', 'Thick Fat', ['Body Slam', 'Protect', 'Celebrate']),
    member('Gengar', 'Cursed Body', ['Night Shade', 'Protect']), ...bench];
  const foe = gator => [gator, member('Umbreon', 'Inner Focus', ['Protect']), ...bench];
  const inputLog = (gator, roll) => [
    `>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
    ...[own, foe(gator)].map((team, i) => `>player p${i + 1} ${JSON.stringify({ name: i === 0 ? 'One' : 'Two', team: Teams.pack(team) })}`),
    '>p1 team 1234', '>p2 team 1234',
    ...['hit', 'nocrit', 'roll9'].map(rule => armLine(parseSpec(`${rule} p1:snorlax bodyslam p2:feraligatr`))),
    armLine(parseSpec('noproc p1:snorlax')),
    armLine(parseSpec('hit p1:gengar nightshade p2:feraligatr')),
    '>p1 move 1 1, move 1 1', '>p2 move 2, move 1',
    ...['hit', 'nocrit', roll].map(rule => armLine(parseSpec(`${rule} p2:feraligatr scald p1:snorlax`))),
    armLine(parseSpec('noproc p2:feraligatr scald')),
    '>p1 move 3, move 2', '>p2 move 1 1, move 1',
  ];
  const play = async (lines) => {
    const stream = new BattleStream({ keepAlive: true });
    const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
    try {
      await stream.write(lines.join('\n'));
      return battleLines(extractChannelMessages(stream.battle.log.join('\n'), [1])[1]);
    } finally {
      stream.destroy();
      await drain;
    }
  };
  const real = inputLog(attacker, 'roll9');
  const observed = await play(real);
  assert(observed.includes('|-damage|p2a: Feraligatr|33/100'), 'Feraligatr is shown at 33% before its Scald');
  // The other spread plays the same view with Torrent on.
  const other = { ...attacker, evs: { hp: 0, spa: 11 }, nature: 'Adamant' };
  let replays = false;
  for (let roll = 0; roll < 16 && !replays; roll++) {
    replays = JSON.stringify(await play(inputLog(other, `roll${roll}`))) === JSON.stringify(observed);
  }
  assert(replays, 'the lower-HP spread reproduces the view');
  const knowledge = new Map([own, foe(attacker)].flatMap((team, s) => team.map((set, i) =>
    [`p${s + 1}:${i}`, freshKnowledge(set, set !== attacker, false, dex)])));
  const hidden = { 'p2:0': { abilities: ['Torrent', 'Sheer Force'] } };
  const pass = await evidencePass({ inputLog: real, observed, channel: 1, knowledge, cache: new Map(), hidden, natureHits: true });
  assert.equal(pass.cutoff, null);
  const { keys, flat, ties } = pass.recs.find(r => r.id === 'p2:0');
  const domain = knowledge.get('p2:0');
  intersectKnowledge(domain, keys, flat, ties);
  assert(containsSpread(domain, attacker.evs, attacker.nature));
  assert(containsSpread(domain, other.evs, other.nature), 'a move-preparation replay kept the spread Torrent boosts at a third');
  console.log('PASS: closed move-preparation rows follow HP read under a hidden ability.');
}

async function checkDrainAfterUnreadHit(dex, formatid) {
  const member = (species, ability, moves, item = '', evs = {}, nature = 'Serious') =>
    ({ species, ability, moves, item, evs, nature, level: 50 });
  const user = member('Kangaskhan', 'Scrappy', ['Celebrate', 'Drain Punch'], 'Kangaskhanite', { atk: 32 }, 'Adamant');
  const scout = member('Gothitelle', 'Frisk', ['Seismic Toss', 'Protect']);
  const target = member('Audino', 'Klutz', ['Seismic Toss', 'Celebrate'], 'Focus Band');
  const partner = member('Chansey', 'Natural Cure', ['Seismic Toss', 'Protect']);
  const bench = [member('Raichu', 'Static', ['Protect']), member('Gengar', 'Cursed Body', ['Protect']),
    member('Torkoal', 'Shell Armor', ['Protect']), member('Pelipper', 'Keen Eye', ['Protect'])];
  const teams = [[user, scout, ...bench], [target, partner, ...bench]];
  const inputLog = [
    `>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
    ...teams.map((team, i) => `>player p${i + 1} ${JSON.stringify({ name: i === 0 ? 'One' : 'Two', team: Teams.pack(team) })}`),
    '>p1 team 1234', '>p2 team 1234',
    '>p1 move 1, move 1 1', '>p2 move 1 1, move 1 1',
    ...['nocrit', 'maxdmg'].map(rule => armLine(parseSpec(`${rule} p1:kangaskhan drainpunch p2:audino`))),
    '>p1 move 2 1 mega, move 2', '>p2 move 2, move 2',
  ];
  const stream = new BattleStream({ keepAlive: true });
  const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
  let observed;
  try {
    await stream.write(inputLog.join('\n'));
    observed = battleLines(extractChannelMessages(stream.battle.log.join('\n'), [1])[1]);
  } finally {
    stream.destroy();
    await drain;
  }
  assert(observed.some(line => line.includes('|Focus Band|[from] ability: Frisk')));
  const attack = observed.slice(observed.findIndex(line => line.includes('|move|p1a: Kangaskhan|Drain Punch|')));
  assert.equal(attack.filter(line => line.startsWith('|-heal|p1a: Kangaskhan|')).length, 2);
  assert(attack.includes('|faint|p2a: Audino'));
  const knowledge = new Map(teams.flatMap((team, s) => team.map((set, i) =>
    [`p${s + 1}:${i}`, freshKnowledge(set, set !== target, false, dex)])));
  clearCensus();
  const pass = await evidencePass({
    inputLog, observed, channel: 1, knowledge, cache: new Map(), record: true,
    hidden: { 'p2:0': { abilities: ['Klutz', 'Regenerator'] } },
  });
  assert.equal(pass.cutoff, null);
  assert(takeCensus().counts['proofs set aside because a dry answer depended on unshown equipment'] > 0);
  const { keys, flat, ties } = pass.recs.find(r => r.id === 'p2:0');
  const targetKnowledge = knowledge.get('p2:0');
  intersectKnowledge(targetKnowledge, keys, flat, ties);
  assert(containsSpread(targetKnowledge, target.evs, target.nature), 'the second drain must not reuse damage from the first hit');
  console.log('PASS: a widened second hit keeps the real spread through both drain heals.');
}

// Both battles display Pelipper in the lead slot. The real switch-out races
// with Zoroark's Speed, while the rebuild sent in Pelipper itself.
async function checkDisguisedLeadSwitchOrder(formatid) {
  const member = (species, ability, evs = {}) =>
    ({ species, ability, moves: ['Protect'], nature: 'Serious', evs, gender: 'M', level: 50 });
  const pelipper = member('Pelipper', 'Keen Eye');
  const gyarados = member('Gyarados', 'Moxie', { spe: 5 });
  const raichu = member('Raichu', 'Static');
  const gengar = member('Gengar', 'Cursed Body');
  const p1 = [pelipper, member('Zoroark-Hisui', 'Illusion'), member('Arcanine', 'Flash Fire'),
    member('Umbreon', 'Inner Focus'), raichu, gengar];
  const p2 = [gyarados, member('Snorlax', 'Immunity'), gengar, raichu,
    member('Dragonite', 'Inner Focus'), member('Torkoal', 'Shell Armor')];
  const input = choice => [
    `>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
    `>player p1 ${JSON.stringify({ name: 'One', team: Teams.pack(p1) })}`,
    `>player p2 ${JSON.stringify({ name: 'Two', team: Teams.pack(p2) })}`,
    `>p1 team ${choice}`, '>p2 team 1234',
    '>p1 switch 3, move 1', '>p2 switch 3, move 1',
  ];
  const play = async (choice, lead, disguise) => {
    const stream = new BattleStream({ keepAlive: true });
    const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
    try {
      const inputLog = input(choice);
      await stream.write(inputLog.slice(0, -2).join('\n'));
      assert.equal(stream.battle.p1.active[0].species.name, lead);
      assert.equal(stream.battle.p1.active[0].illusion?.name, disguise);
      await stream.write(inputLog.slice(-2).join('\n'));
      const lines = battleLines(extractChannelMessages(stream.battle.log.join('\n'), [0])[0]);
      return { inputLog, lines };
    } finally {
      stream.destroy();
      await drain;
    }
  };
  const { lines: observed } = await play('2351', 'Zoroark-Hisui', 'Pelipper');
  const { inputLog, lines: rebuilt } = await play('1354', 'Pelipper');
  const switchAt = observed.findIndex(line => line.startsWith('|switch|p1a: Raichu|'));
  assert(switchAt > 0);
  assert.deepEqual(rebuilt.slice(0, switchAt), observed.slice(0, switchAt));
  assert.equal(rebuilt[switchAt], observed[switchAt + 1]);
  assert.equal(rebuilt[switchAt + 1], observed[switchAt]);
  assert.match(rebuilt[switchAt], /^\|switch\|p2a: Gengar\|/);

  const possible = freshKnowledge(pelipper, false);
  const knowledge = new Map([['p1:0', possible], ['p2:0', freshKnowledge(gyarados, true)]]);
  const pass = await evidencePass({ inputLog, observed, channel: 0, knowledge, cache: new Map(), record: true });
  const { keys, flat, ties } = pass.recs.find(r => r.id === 'p1:0');
  intersectKnowledge(possible, keys, flat, ties);
  assert(containsSpread(possible, pelipper.evs), "the disguised lead's switch removed Pelipper's real Speed");
  console.log("PASS: an ambiguous lead's switch order keeps the real Speed.");
}

async function checkItemTransfers(dex, formatid) {
  const member = (species, ability, item = '', moves = ['Protect']) => ({ species, ability, item, moves, level: 50 });
  const bench = [member('Raichu', 'Static'), member('Gengar', 'Cursed Body'),
    member('Torkoal', 'Shell Armor'), member('Pelipper', 'Keen Eye')];
  const foes = [
    member('Dusknoir', 'Frisk', 'Leftovers', ['Leer']),
    member('Snorlax', 'Immunity', 'Black Glasses', ['Amnesia']),
    ...bench,
  ];
  const play = async item => {
    const teams = [
      [member('Meowscarada', 'Overgrow', item, ['Thief', 'Protect', 'Fling']),
        member('Delphox', 'Magician', '', ['Psychic', 'Protect']), ...bench],
      foes,
    ];
    const stream = new BattleStream({ keepAlive: true });
    const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
    try {
      await stream.write([
        `>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
        ...teams.map((team, i) => `>player p${i + 1} ${JSON.stringify({ name: `Player ${i + 1}`, team: Teams.pack(team) })}`),
        '>p1 team 1234', '>p2 team 1234',
        item ? '>p1 move 3 1, move 2' : '>p1 move 2, move 2', '>p2 move 1, move 1',
        '>p1 move 1 1, move 1 2', '>p2 move 1, move 1',
      ].join('\n'));
      return battleLines(extractChannelMessages(stream.battle.log.join('\n'), [0])[0]);
    } finally {
      stream.destroy();
      await drain;
    }
  };
  const log = await play('');
  const thief = log.findIndex(l => l.startsWith('|-item|p1a: Meowscarada|Leftovers|[from] move: Thief'));
  assert(thief > 0 && log[thief - 1].startsWith('|-enditem|p2a: Dusknoir|Leftovers|[silent]'));
  assert(log.some(l => l.startsWith('|-item|p1b: Delphox|Black Glasses|[from] ability: Magician')));
  const [unrevealed] = setsFromLog(log.slice(0, log.indexOf('|turn|2')), 'p1', formatid, { channel: 2 }).sets;
  const snapshot = closedUsageFor(formatid, '2026-12-07', `${formatid}bo3`);
  assert.equal(unrevealed.boxes.item, 'assumed');
  assert(!withinUsageCut(snapshot, dex, unrevealed, 'item', ''));
  for (const recipient of setsFromLog(log, 'p1', formatid, { channel: 2 }).sets.slice(0, 2)) {
    assert.equal(recipient.boxes.item, 'read');
    assert.equal(recipient.item, '');
    assert(withinUsageCut(snapshot, dex, recipient, 'item', ''));
  }
  const donors = setsFromLog(log, 'p2', formatid).sets;
  assert.deepEqual(donors.slice(0, 2).map(set => [set.item, set.boxes.item]),
    [['Leftovers', 'read'], ['Black Glasses', 'read']]);
  const afterFling = await play('Wide Lens');
  assert(afterFling.some(l => l.startsWith('|-item|p1a: Meowscarada|Leftovers|[from] move: Thief')));
  const [spent] = setsFromLog(afterFling, 'p1', formatid).sets;
  assert.equal(spent.item, 'Wide Lens');
  assert.equal(spent.boxes.item, 'read');
  console.log('PASS: simulator item transfers reveal empty recipients and preserve the original donor and spent items.');
}

async function checkItemGains(Dex) {
  const { formatid, pickup, pickpocket, illusionReturn } = itemGains;
  const play = async ({ teams, choices }) => {
    for (const team of teams) assert.equal(TeamValidator.get(formatid).validateTeam(structuredClone(team)), null);
    const stream = new BattleStream({ keepAlive: true });
    const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
    try {
      await stream.write([
        `>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
        ...teams.map((team, i) => `>player p${i + 1} ${JSON.stringify({ name: `Player ${i + 1}`, team: Teams.pack(team) })}`),
        '>p1 team 1234', '>p2 team 1234', ...choices,
      ].join('\n'));
      return battleLines(extractChannelMessages(stream.battle.log.join('\n'), [0])[0]);
    } finally {
      stream.destroy();
      await drain;
    }
  };
  const pickupLog = await play(pickup);
  assert(pickupLog.includes('|-item|p1a: Dedenne|Wide Lens|[from] ability: Pickup'));
  const pickpocketLog = await play(pickpocket);
  const gain = pickpocketLog.indexOf('|-item|p1a: Grimmsnarl|Air Balloon|[from] ability: Pickpocket|[of] p2a: Incineroar');
  assert(gain >= 2 && pickpocketLog[gain - 2] === '|-item|p1a: Grimmsnarl|Air Balloon');
  const loss = pickpocketLog.findIndex(l => l.startsWith('|-enditem|p1a: Grimmsnarl|Air Balloon'));
  assert(loss > gain);
  const dex = Dex.forFormat(formatid);
  const snapshot = closedUsageFor(formatid, '2026-12-07');
  for (const log of [pickupLog, pickpocketLog.slice(0, gain + 1), pickpocketLog]) {
    const [set] = setsFromLog(log, 'p1', formatid, { channel: 2 }).sets;
    const real = log === pickupLog ? pickup.teams[0][0] : pickpocket.teams[0][0];
    assert.equal(set.item, '');
    assert.equal(set.boxes.item, 'read');
    assert(!outsideUsageFields(snapshot, dex, set, real).includes('item'));
    // The public announcement can precede the line identifying the donor.
    // Even then the recipient started empty in the spectator's view too.
    for (const [viewFormat, channel] of [[formatid, 0], ['gen9vgc2025regi', 2]]) {
      const [recipient] = setsFromLog(log, 'p1', viewFormat, { channel }).sets;
      assert.deepEqual([recipient.item, recipient.boxes.item], [real.item, 'read']);
    }
  }
  const [dedenneWithoutGain] = setsFromLog(pickupLog.slice(0, pickupLog.indexOf('|turn|1')), 'p1', formatid, { channel: 2 }).sets;
  assert(outsideUsageFields(snapshot, dex, dedenneWithoutGain, pickup.teams[0][0]).includes('item'));
  const [donor] = setsFromLog(pickpocketLog, 'p2', formatid).sets;
  assert.equal(donor.item, 'Air Balloon');
  assert.equal(donor.boxes.item, 'read');
  console.log('PASS: donorless and early-announced item gains preserve starting equipment in the closed grade through a later loss.');
  console.log('PASS: the spectator also identifies empty starting slots before a gain.');

  const returned = await play(illusionReturn);
  const flung = returned.findIndex(line => line.startsWith('|-enditem|p1a: Meowscarada|Wide Lens'));
  const sentOut = returned.findLastIndex(line => line.startsWith('|switch|p1a: Meowscarada|'));
  const hit = returned.findLastIndex(line => line.startsWith('|-damage|p1a: Meowscarada|'));
  const thief = returned.findIndex(line => line.startsWith('|-item|p1a: Meowscarada|Leftovers|[from] move: Thief'));
  assert(flung > 0 && flung < sentOut && sentOut < hit && hit < thief);
  const read = lines => setsFromLog(lines, 'p1', formatid, { channel: 2 }).sets;
  const before = read(returned.slice(0, sentOut));
  assert.deepEqual(before[0].boxes.assumedItems, ['Wide Lens']);
  assert.deepEqual(before[3].boxes.assumedItems, ['Wide Lens']);
  const [after] = read(returned);
  assert.deepEqual(setsFromLog(returned, 'p1', formatid).sets[0].boxes, after.boxes);
  assert.equal(after.boxes.item, 'assumed');
  assert.equal(after.item, 'Wide Lens');
  assert(after.boxes.assumedItems.includes('Wide Lens'));
  console.log('PASS: a switch after an ambiguous item loss preserves the starting item as a candidate through a later settled gain.');
}

function checkIllusionItems(dex, formatid) {
  const log = [
    '|poke|p2|Zoroark, L50|', '|poke|p2|Scizor, L50|', '|poke|p2|Persian-Alola, L50|', '|poke|p2|Incineroar, L50|',
    '|switch|p1a: Dusknoir|Dusknoir, L50|100/100',
    '|switch|p2a: Scizor|Scizor, L50|100/100',
    '|-item|p2a: Scizor|Air Balloon',
    '|switch|p2a: Persian|Persian-Alola, L50|100/100',
    '|-item|p2a: Persian|Wide Lens|[from] move: Thief|[of] p1a: Dusknoir',
    '|switch|p2a: Incineroar|Incineroar, L50|94/100',
    '|-heal|p2a: Incineroar|100/100|[from] item: Leftovers',
  ];
  const { sets } = setsFromLog(log, 'p2', formatid, { channel: 1 });
  const items = ['Air Balloon', '', 'Leftovers'];
  assert.deepEqual(sets.map(set => set.boxes.assumedItems), [items, ...items.map(item => [item])]);
  const snapshot = { items: Object.fromEntries(sets.map(set => [set.species, {}])) };
  for (const set of sets) {
    assert.equal(set.boxes.item, 'assumed');
    for (const item of set.boxes.assumedItems) assert(withinUsageCut(snapshot, dex, set, 'item', item));
    assert(!withinUsageCut(snapshot, dex, set, 'item', 'Wide Lens'));
  }
  const [unmasked] = setsFromLog([...log, '|replace|p2a: Zoroark|Zoroark, L50|100/100'], 'p2', formatid, { channel: 1 }).sets;
  assert.equal(unmasked.item, 'Leftovers');
  assert.equal(unmasked.boxes.item, 'read');
  assert.equal(unmasked.boxes.assumedItems, undefined);
  console.log('PASS: every ambiguous starting item, including an empty slot, stays eligible for each possible Illusion origin.');

  const real = { species: 'Zoroark', moves: ['Protect', 'Nasty Plot'] };
  const chosen = [...log, '|move|p2a: Incineroar|Nasty Plot|p2a: Incineroar',
    '|replace|p2a: Zoroark|Zoroark, L50|100/100'];
  assert.deepEqual(chosenMovesMissing(chosen, 'p2', real, { moves: [] }, dex), ['Nasty Plot']);
  assert.deepEqual(chosenMovesMissing(chosen, 'p2', real, { moves: ['Nasty Plot'] }, dex), []);
}

function checkBestOfUsageCut() {
  const format = 'gen9championsvgc2026regmc';
  const dex = TeamValidator.get(format).dex;
  const gholdengo = { species: 'Gholdengo', item: 'Iron Ball', ability: 'Good as Gold', nature: 'Serious', moves: ['Nasty Plot'] };
  const partner = { species: 'Scizor', ability: 'Technician', nature: 'Serious', moves: ['Protect'] };
  const known = [true, false];
  const observed = [];
  const closed = {
    formatid: format, channel: 1, battleDate: '2026-12-07', known, observed,
    sets: [[partner], [{ ...gholdengo, item: '', boxes: { item: 'assumed', ability: 'read' } }]],
  };
  const open = { ...closed, sets: [[partner], [gholdengo]] };
  const build = (source, speed) => {
    const kn = freshKnowledge(gholdengo, false, false, dex);
    if (speed !== undefined) pinKnowledge(kn, { hp: 32, atk: 2, def: 0, spa: 0, spd: 0, spe: speed });
    const id = 'p2:0';
    const record = inferenceRecord({
      complete: true, rounds: 1, pokemon: [{ id, species: gholdengo.species }], knowledge: new Map([[id, kn]]),
      events: [], checks: [],
    }, ['p2'], null, source);
    // Combination reads saved recordings, including the serialized boxes.
    return JSON.parse(JSON.stringify(record));
  };
  const own = {
    format, p1: 'Player 1', p2: 'Player 2', complete: true,
    bestOf: { of: 3, game: 1, set: 'battle-bestof3-test', sheets: [Teams.pack([partner]), Teams.pack([gholdengo])] },
    inference: build(open),
  };
  const cut = build(closed, 27);
  const sibling = { ...own, bestOf: { ...own.bestOf, game: 2 }, inference: cut };
  const real = { hp: 32, atk: 2, def: 0, spa: 0, spd: 0, spe: 32 };
  const keepsReal = result => containsSpread(unpackKnowledge(result.inference.pokemon[0].knowledge), real, 'Serious');
  const combined = combineGames(own, [sibling]);
  assert.equal(combined.combined.length, 0, 'a closed sibling excluded the published Iron Ball');
  assert(keepsReal(combined));
  assert.match(combined.skipped[0].reason, /2026-11.*usage cut excludes equipment/);
  assert(!cut.equipmentCut.teams[1][0].items.includes('ironball'));
  const revealed = { ...closed, sets: [[partner], [{ ...gholdengo, boxes: { item: 'read', ability: 'read' } }]] };
  const spectator = { ...closed, channel: 0 };
  const undated = { ...closed, battleDate: null };
  for (const source of [closed, spectator, undated]) {
    const legacy = build(source, 27);
    delete legacy.equipmentCut;
    const result = combineGames(own, [{ ...sibling, inference: legacy }]);
    assert.equal(result.combined.length, 0, 'a legacy closed sibling has unknown cut status');
    assert(keepsReal(result));
  }
  for (const source of [open, revealed, spectator, undated]) {
    const allowed = combineGames(own, [{ ...sibling, inference: build(source, 32) }]);
    assert.equal(allowed.combined.length, 1);
    assert(keepsReal(allowed));
  }
  for (const source of [open, spectator, undated]) assert.equal(build(source).equipmentCut, null);
  const legacyOpen = build(open, 32);
  delete legacyOpen.equipmentCut;
  assert.equal(combineGames(own, [{ ...sibling, inference: legacyOpen }]).combined.length, 1);
  delete legacyOpen.source;
  const preCut = combineGames(own, [{ ...sibling, inference: legacyOpen }]);
  assert.equal(preCut.combined.length, 1, 'recordings saved before source metadata predate the usage cut');
  assert(keepsReal(preCut));
  console.log('PASS: best-of-three combination preserves the published set when a closed sibling excludes its equipment.');
}

async function checkClosedUsage(dex) {
  const assumed = { species: 'Gholdengo', boxes: { item: 'assumed' } };
  const usage = { items: { Gholdengo: { choicespecs: 0.01, choicescarf: 0.009 } } };
  assert.equal(closedUsageFor(format.id), undefined);
  assert.equal(closedUsageFor(format.id, '2026-02-31'), undefined);
  assert.equal(closedUsageFor(format.id, '2026-12-01-invalid'), undefined);
  assert.equal(closedUsageFor(format.id, '2026-03-31'), undefined);
  assert.equal(closedUsageFor('gen9ou', '2026-12-01'), undefined);
  assert.equal(closedUsageFor('gen9championsvgc2026regmc', '2026-10-04')?.month, '2026-09');
  assert.equal(closedUsageFor(format.id, '2026-11-30')?.month, '2026-10');
  for (const id of ['fuzz:9999', 'mimic:gen9championsvgc2026regmdbo3-9999999999']) {
    assert(!BATTLES.some(battle => battle.id === id));
    assert.equal(closedUsageFor(format.id, gradeBattleDate(id))?.month, '2026-11');
  }
  assert(withinUsageCut(usage, dex, assumed, 'item', 'Choice Specs'));
  assert(!withinUsageCut(usage, dex, assumed, 'item', 'Choice Scarf'));
  assert(withinUsageCut(usage, dex, { ...assumed, boxes: { item: 'read' } }, 'item', 'Choice Scarf'));
  assert.deepEqual(outsideUsageFields(usage, dex, assumed, { item: 'Choice Scarf' }), ['item']);
  assert.deepEqual(outsideUsageFields(usage, dex, { ...assumed, boxes: { item: 'read' } }, { item: 'Choice Scarf' }), []);
  assert(withinUsageCut(usage, dex, { ...assumed, species: 'Regidrago' }, 'item', 'Choice Scarf'));
  const fallback = closedUsageFor(format.id, '2026-12-01');
  assert.equal(fallback?.month, '2026-11');
  assert(fallback?.formatFallback);
  assert(withinUsageCut(fallback, dex, assumed, 'item', 'Choice Specs'));
  assert(!withinUsageCut(fallback, dex, assumed, 'item', 'Oran Berry'));
  const beforeAbility = {
    ...fallback, format: `${format.id}@@@-Good as Gold`, abilities: { Gholdengo: {} },
  };
  assert(withinUsageCut(beforeAbility, dex, { ...assumed, boxes: { ability: 'assumed' } }, 'ability', 'Good as Gold'));
  const unknownFormat = closedUsageFor(format.id, '2026-05-01');
  assert.equal(unknownFormat?.format, 'gen9championsvgc2026regma');
  assert.equal(runtimeDex.formats.get(unknownFormat.format).exists, false);
  const withUnknownLegality = { ...unknownFormat, items: usage.items };
  assert(withinUsageCut(withUnknownLegality, dex, assumed, 'item', 'Choice Scarf'));
  console.log('PASS: closed usage respects the cutoff, log evidence, date, and source format legality.');

  const snapshot = closedUsageFor(format.id, '2026-12-01', 'gen9championsvgc2026regmdbo3');
  const log = [
    '|poke|p1|Gholdengo, L50|', '|poke|p2|Rotom-Wash, L50|',
    '|switch|p1a: Gholdengo|Gholdengo, L50|100/100', '|switch|p2a: Rotom|Rotom-Wash, L50|100/100',
    '|turn|1', '|move|p2a: Rotom|Protect|p2a: Rotom', '|turn|2',
  ];
  const transfer = [
    '|move|p1a: Gholdengo|Trick|p2a: Rotom',
    '|-activate|p1a: Gholdengo|move: Trick|[of] p2a: Rotom',
    '|-item|p2a: Rotom|Sitrus Berry|[from] move: Trick',
    '|-enditem|p1a: Gholdengo|Sitrus Berry|[silent]|[from] move: Trick',
  ];
  const [unrevealed] = setsFromLog(log, 'p2', format.id).sets;
  assert.equal(unrevealed.boxes.item, 'assumed');
  assert(!withinUsageCut(snapshot, dex, unrevealed, 'item', ''));
  const switcheroo = transfer.map(line => line.replace('|Trick|', '|Switcheroo|').replace('[from] move: Trick', '[from] move: Switcheroo'));
  for (const lines of [transfer, switcheroo]) {
    const [revealed] = setsFromLog([...log, ...lines], 'p2', format.id, { channel: 1 }).sets;
    assert.equal(revealed.boxes.item, 'read');
    assert.equal(revealed.item, '');
    assert(withinUsageCut(snapshot, dex, revealed, 'item', ''));
  }
  const spent = '|-enditem|p2a: Rotom|Lum Berry|[eat]';
  const [consumed] = setsFromLog([...log, spent, ...transfer], 'p2', format.id).sets;
  assert.equal(consumed.item, 'Lum Berry');
  assert.equal(consumed.boxes.item, 'read');
  assert.equal(battleDateOf(log), null);
  console.log('PASS: a late one-way item swap preserves a revealed empty starting slot through the cutoff.');

  const tmp = fs.mkdtempSync(path.join(tmpdir(), 'encoreable-battle-date-'));
  try {
    const replay = path.join(tmp, 'replay.json');
    fs.writeFileSync(replay, JSON.stringify({
      log: '|tier|[Gen 9 Champions] VGC 2026 Reg M-D', uploadtime: 1796601600,
    }));
    assert.equal(loadSource(replay).battleDate, null);
    const bundle = path.join(tmp, 'open.jsonl');
    const other = `${bundle}.gz`;
    const entry = id => JSON.stringify({ id, log: '|tier|[Gen 9 Champions] VGC 2026 Reg M-D\n|player|p1|Pokémon' });
    const packed = `${entry('b')}\r\n\n${entry('a')}`;
    fs.writeFileSync(bundle, packed);
    fs.writeFileSync(other, gzipSync(entry('c')));
    fs.writeFileSync(path.join(tmp, 'a.json'), entry('a'));
    assert.deepEqual(mimicNames(bundle), ['a', 'b']);
    assert.deepEqual(mimicNames(other), ['c']);
    const saved = mimicSource([tmp], 'a');
    assert.deepEqual({ ...mimicSource([other, bundle], 'a'), file: saved.file }, saved);
    assert.equal(mimicSource([bundle, other], 'c').replayId, 'c');
    assert.throws(() => mimicSource([bundle], 'missing'), /No source/);
    const duplicate = path.join(tmp, 'duplicate.jsonl');
    fs.writeFileSync(duplicate, `${packed}\n${entry('a')}`);
    assert.throws(() => mimicNames(duplicate), /repeats replay/);
    const rebuilt = path.join(tmp, 'reconstructed.log.json');
    const data = { reconstructed: true, log: ['|t:|1796601600'], timestamp: '2026-12-07T00:00:00.000Z' };
    fs.writeFileSync(rebuilt, JSON.stringify(data));
    assert.equal(loadSource(rebuilt).battleDate, null);
    fs.writeFileSync(rebuilt, JSON.stringify({ ...data, battleDate: '2026-10-04' }));
    assert.equal(loadSource(rebuilt).battleDate, '2026-10-04');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('PASS: upload and reconstruction timestamps cannot date an undated replay.');

  const spreadPrior = usageSpreads();
  assert.equal(createHash('sha256').update(JSON.stringify(spreadPrior)).digest('hex').slice(0, 16), '52468dff24156b2b');
  const [rotom] = usualSpreads(spreadPrior.spreads, dex, { species: 'Rotom-Wash', nature: 'Modest' });
  assert.deepEqual(rotom.evs, { hp: 32, atk: 0, def: 0, spa: 12, spd: 22, spe: 0 });
  console.log('PASS: the production spread prior uses the original Modest Rotom-Wash start.');
  await checkItemTransfers(dex, format.id);
  await checkItemGains(runtimeDex);
  checkIllusionItems(dex, format.id);
  checkBestOfUsageCut();
}

function checkTeamConsistency() {
  const make = (keys, { atk = [0], spa = [0], spe = [0] } = {}, known = false) => {
    const kn = freshKnowledge(known ? { evs: { hp: KEY_HP[keys[0]], def: KEY_DEF[keys[0]], spd: KEY_SPD[keys[0]], atk: atk[0], spa: spa[0], spe: spe[0] } } : {}, known);
    if (known) return kn;
    kn.keys.fill(0);
    for (const k of keys) kn.keys[k] = 1;
    for (const stat of FLAT) kn.dom[stat].fill(0);
    for (const v of atk) kn.dom.atk[v] = 1;
    for (const v of spa) kn.dom.spa[v] = 1;
    for (const v of spe) kn.dom.spe[v] = 1;
    return kn;
  };
  const speeds = Array.from({ length: SPAN }, (_, sp) => sp);

  // 1. 4-Pokémon cycle (a >= c >= d >= b and a hits b): pair, star, and
  // triangle projections keep (bulky, spe=20), while global team consistency
  // proves a.atk + a.spe = 30 + 20 > 46 impossible.
  {
    const a = 'p1:0', b = 'p2:0', c = 'p1:1', d = 'p2:1';
    const kA = keyOf(20, 0, 0), weak = keyOf(0, 0, 0), bulky = keyOf(0, 10, 0), k0 = keyOf(0, 0, 0);
    const map = new Map([
      [a, make([kA], { atk: [0, 30], spe: [10, 20] })],
      [b, make([weak, bulky], { spe: [10, 20] })],
      [c, make([k0], { spe: [10, 20] })],
      [d, make([k0], { spe: [10, 20] })],
    ]);
    const joints = indexJoints([{ attacker: a, defender: b, stat: 'atk', rows: [[weak, 1, 0], [bulky, 1 << 30, 0]] }]);
    const orders = [
      { fast: d, slow: b, tf: speeds, ts: speeds },
      { fast: c, slow: d, tf: speeds, ts: speeds },
      { fast: a, slow: c, tf: speeds, ts: speeds },
    ];
    applyJoints(map, joints, orders);
    projectSharedAttacks(map, joints, orders);
    assert(containsSpread(map.get(b), { def: 10, spe: 20 }), 'pair/star/triangle projections should not close the 4-cycle');
    projectTeamConsistency(map, joints, orders);
    assert(!containsSpread(map.get(b), { def: 10, spe: 20 }), 'projectTeamConsistency must eliminate the 4-cycle FP');
    assert(containsSpread(map.get(b), { def: 10, spe: 10 }) && containsSpread(map.get(b), { def: 0, spe: 20 }));
  }

  // 2. nf === 2 (atk + spa with no Speed orders): stride indexing must keep
  // asymmetric (atk=3, spa=7) and drop swapped (atk=7, spa=3).
  {
    const a = 'p1:0', b = 'p2:0';
    const kA = keyOf(20, 20, 16), kB = keyOf(0, 0, 0);
    const map = new Map([
      [a, make([kA], { atk: [3, 7], spa: [3, 7], spe: [0] })],
      [b, make([kB], { spe: [0] })],
    ]);
    const joints = indexJoints([
      { attacker: a, defender: b, stat: 'atk', rows: [[kB, 1 << 3, 0]] },
      { attacker: a, defender: b, stat: 'spa', rows: [[kB, 1 << 7, 0]] },
    ]);
    projectTeamConsistency(map, joints, []);
    assert(containsSpread(map.get(a), { hp: 20, def: 20, spd: 16, atk: 3, spa: 7, spe: 0 }));
    assert(!containsSpread(map.get(a), { hp: 20, def: 20, spd: 16, atk: 7, spa: 3, spe: 0 }));
  }

  // 3. hasCross joint-row consistency: kBad requires atk=1 on spe=1 while the
  // cross row requires atk=2 on (a.spe=1, b.spe=1).
  {
    const a = 'p1:0', b = 'p2:0';
    const k0 = keyOf(0, 0, 0), k1 = keyOf(1, 0, 0), kBad = keyOf(2, 0, 0);
    const A = make([k0], { atk: [1, 2], spe: [0, 1] });
    const B = make([k0, k1, kBad], { spe: [0, 1] });
    B.ties.spe = newTie();
    B.ties.spe[2 * k0] = 1 << 0;
    B.ties.spe[2 * k1] = 1 << 1;
    B.ties.spe[2 * kBad] = 1 << 1;
    const joints = indexJoints([{
      attacker: a, defender: b, stat: 'atk',
      rows: [[k0, (1 << 1) | (1 << 2), 0], [k1, (1 << 1) | (1 << 2), 0], [kBad, 1 << 1, 0]],
      crossRows: [{
        target: 'spe', other: 'spe', otherOnDefender: false,
        members: [[0, 1 << 0], [1, 1 << 1], [0, 1 << 1], [1, 1 << 0]],
        rows: [[[k0, k1, kBad], [0, 1 << 1, 1, 1 << 2, 2, 0, 3, 0]]],
      }],
    }]);
    // The defender's two Speeds are both compatible with the same bulk
    // group. Pinning only the wrong Speed used to give a false witness
    // that was tried over and over until the entire work budget ran out.
    const stats = [];
    const pair = new Map([[a, A], [b, B]]);
    projectTeamConsistency(pair, joints, [], { workBudget: 10_000, measure: true, stats });
    assert.equal(stats[0].capped, false);
    assert.deepEqual(stats[0].nodes.get(a), { displayed: 4, support: 2, slack: 2, unknown: 0 });
    assert.deepEqual(stats[0].nodes.get(b), { displayed: 3, support: 2, slack: 1, unknown: 0 });
    const incomplete = [];
    projectTeamConsistency(pair, joints, [], { setupBudget: 1, measure: true, stats: incomplete });
    assert(incomplete[0].capped);
    assert(containsSpread(B, { hp: 2, spe: 1 }));
    projectTeamConsistency(pair, joints, []);
    assert.equal(B.keys[kBad], 0);
    assert.equal(B.keys[k0], 1);
    assert.equal(B.keys[k1], 1);
    assert(containsSpread(A, { atk: 1, spe: 0 }) && containsSpread(A, { atk: 2, spe: 1 }));
    assert(!containsSpread(A, { atk: 1, spe: 1 }) && !containsSpread(A, { atk: 2, spe: 0 }));
  }

  // Several defender values at one key. The row reads both of them.
  // A second key has no unary row, so is free even with a cross table.
  {
    const a = 'p1:0', b = 'p2:0';
    const k0 = keyOf(0, 0, 0), k1 = keyOf(1, 0, 0);
    const A = make([k0], { atk: [32] });
    const B = make([k0, k1], { spa: [0, 32], spe: [0, 32] });
    const joints = indexJoints([{
      attacker: a, defender: b, stat: 'atk', rows: [[k0, 0, 1]],
      crossRows: [{
        target: 'spe', other: 'spa', otherOnDefender: true,
        members: [[0, 1], [0, 2 ** 32], [32, 1], [32, 2 ** 32]],
        rows: [[[k0, k1], [0, 2 ** 32, 3, 2 ** 32]]],
      }],
    }]);
    const pair = new Map([[a, A], [b, B]]);
    projectTeamConsistency(pair, joints, []);
    for (const hp of [0, 1]) for (const spa of [0, 32]) for (const spe of [0, 32]) {
      assert.equal(containsSpread(B, { hp, spa, spe }), hp === 1 || spa === spe);
    }
  }

  // Distinct row masks can be the same question once the attacker's
  // domain is known. Every measured key below needs an unavailable
  // Attack. The one absent row still allows both of the defender's sets.
  {
    const a = 'p1:0', b = 'p2:0';
    const keys = Array.from({ length: 64 }, (_, i) => keyOf(i >> 3, i & 7, 14 - (i >> 3) - (i & 7)));
    const zero = keyOf(0, 0, 0);
    const A = make(keys, { atk: [0, 1] });
    const B = make([zero]);
    const links = indexJoints([
      { attacker: b, defender: a, stat: 'atk', rows: keys.slice(1).map((k, i) => [k, (i + 1) << 1, 0]) },
      { attacker: a, defender: b, stat: 'atk', rows: [[zero, 3, 0]] },
    ]);
    const pair = new Map([[a, A], [b, B]]);
    projectTeamConsistency(pair, links, [], { setupBudget: 600 });
    assert.equal(spreadsLeft(A), 2);
    for (const atk of [0, 1]) assert(containsSpread(A, { spd: 14, atk }));
  }

  // Changing only the row of a self link rules out a local combination.
  // All external classes and both receiver groups still have a witness.
  {
    const a = 'p1:0', b = 'p2:0';
    const free = keyOf(0, 0, 0), linked = keyOf(1, 0, 0);
    const A = make([free, linked], { atk: [0, 1] });
    const B = make([free]);
    const links = indexJoints([
      { attacker: a, defender: a, stat: 'atk', rows: [[linked, 2, 0]] },
      { attacker: a, defender: b, stat: 'atk', rows: [[free, 3, 0]] },
    ]);
    projectTeamConsistency(new Map([[a, A], [b, B]]), links);
    assert.equal(spreadsLeft(A), 3);
    assert(!containsSpread(A, { hp: 1, atk: 0 }));
    assert(containsSpread(A, { hp: 1, atk: 1 }));
    for (const atk of [0, 1]) assert(containsSpread(A, { hp: 0, atk }));
  }

  // 4. Known-Pokémon interaction: constrains unknown partners without mutating
  // the known Pokémon's own knowledge.
  {
    const a = 'p1:0', b = 'p2:0', k = 'p2:1';
    const k0 = keyOf(0, 0, 0);
    const allSpe = Array.from({ length: 11 }, (_, i) => i);
    const A = make([k0], { atk: [0], spe: allSpe });
    const B = make([k0], { spe: allSpe });
    const K = make([k0], { spe: [5] }, true);
    const snap = () => JSON.stringify([[...K.keys], FLAT.map(s => [...K.dom[s]]), K.ties]);
    const before = snap();
    const joints = indexJoints([{ attacker: a, defender: b, stat: 'atk', rows: [[k0, 1, 0]] }]);
    const orders = [
      { fast: k, slow: a, tf: speeds, ts: speeds },
      { fast: a, slow: b, tf: speeds, ts: speeds },
    ];
    projectTeamConsistency(new Map([[a, A], [b, B], [k, K]]), joints, orders);
    assert.equal(Math.max(...aliveOf(A.dom.spe)), 5);
    assert.equal(Math.max(...aliveOf(B.dom.spe)), 5);
    assert.equal(snap(), before);
  }
  console.log('PASS: projectTeamConsistency handles 4-mon cycles, nf=2 atk+spa strides, crossRows, and known Pokemon.');
}

async function checkClosedStage2(dex, formatid) {
  const mon = (species, ability, held, moveList, evs = {}, nature = 'Hardy') => ({
    name: species, species, ability, item: held, moves: moveList, evs, nature,
    gender: ['Metagross', 'Gholdengo'].includes(species) ? 'N' : 'M', level: 50,
  });
  const bench = [
    mon('Gengar', 'Cursed Body', 'Gengarite', ['Protect'], { spe: 32 }, 'Timid'),
    mon('Metagross', 'Clear Body', 'Metagrossite', ['Protect'], { atk: 32 }, 'Adamant'),
    mon('Charizard', 'Solar Power', 'Charizardite Y', ['Protect'], { spa: 32 }, 'Timid'),
    mon('Baxcalibur', 'Thermal Exchange', 'Baxcalibrite', ['Protect'], { atk: 32 }, 'Adamant'),
    mon('Tyranitar', 'Sand Stream', 'Tyranitarite', ['Protect'], { atk: 32 }, 'Adamant'),
    mon('Slowbro', 'Regenerator', 'Slowbronite', ['Protect'], { hp: 32 }, 'Bold'),
  ];
  const pad = leads => [...leads, ...bench.filter(b => !leads.some(a => a.species === b.species)).slice(0, 4)];
  const playClosed = async (teams, turns, fmt = formatid, { seed = '1,2,3,4', preview = ['team 1234', 'team 1234'], usageFormat, channel = 1 } = {}) => {
    const inputLog = [
      `>start ${JSON.stringify({ formatid: fmt, seed })}`,
      ...teams.map((team, i) => `>player p${i + 1} ${JSON.stringify({ name: `Player ${i + 1}`, team: Teams.pack(team) })}`),
      ...preview.map((choice, i) => `>p${i + 1} ${choice}`),
      ...turns.flatMap(t => t.map((c, i) => `>p${i + 1} ${c}`)),
    ];
    const stream = new BattleStream({ keepAlive: true });
    const drain = (async () => { for await (const _ of stream) { /* discard */ } })();
    let observed;
    try {
      await stream.write(inputLog.join('\n'));
      observed = battleLines(extractChannelMessages(stream.battle.log.join('\n'), [channel])[channel]);
    } finally {
      stream.destroy();
      await drain;
    }
    const known = [channel === 1, channel === 2];
    const read = setsFromLog(observed, channel === 1 ? 'p2' : 'p1', fmt, { standIn: true, channel }).sets;
    const inf = await inferSpreads({
      formatid: fmt, sets: teams.map((team, s) => known[s] ? team : read), known,
      playerNames: ['Player 1', 'Player 2'], observed, channel, battleDate: '2026-12-07', usageFormat,
      sampleSeed: 1, threads: 1, usage: usageSpreads()?.spreads || null,
    });
    return { observed, inf };
  };

  // 1. Simulator refutation (2-move Choice lock, Intimidate, Flame/Toxic Orb,
  // Life Orb) + Item Clause propagation from Gyarados's revealed Leftovers.
  {
    const p1 = pad([
      mon('Gengar', 'Cursed Body', 'Gengarite', ['Night Shade', 'Protect'], { spe: 32 }, 'Timid'),
      mon('Clefable', 'Unaware', 'Babiri Berry', ['Amnesia', 'Protect'], { hp: 32, def: 16 }, 'Calm'),
    ]);
    const p2 = pad([
      mon('Dragonite', 'Inner Focus', 'Yache Berry', ['Protect', 'Facade'], { hp: 16, atk: 16, spe: 16 }, 'Adamant'),
      mon('Gyarados', 'Moxie', 'Leftovers', ['Dragon Dance', 'Protect'], { hp: 16, def: 16, spd: 16 }, 'Impish'),
    ]);
    const { inf } = await playClosed([p1, p2], [
      ['move 1 2, move 1', 'move 1, move 1'],
      ['move 2, move 1', 'move 2 2, move 2'],
    ]);
    assert.equal(inf.complete, true);
    const dEq = inf.equipment.get('p2:0');
    const gEq = inf.equipment.get('p2:1');
    const dItems = new Set(dEq.items.map(toID));
    const gAbils = new Set(gEq.abilities.map(toID));
    assert(dItems.has('yacheberry'), 'real Yache Berry must survive');
    for (const refuted of ['choicescarf', 'choiceband', 'choicespecs', 'assaultvest', 'flameorb', 'toxicorb', 'lifeorb', 'leftovers']) {
      assert(!dItems.has(refuted), `Dragonite should refute ${refuted}`);
    }
    assert(gAbils.has('moxie') && !gAbils.has('intimidate'), 'Gyarados should refute unshown Intimidate');
    assert(containsSpread(inf.knowledge.get('p2:0'), p2[0].evs, p2[0].nature));
    assert(containsSpread(inf.knowledge.get('p2:1'), p2[1].evs, p2[1].nature));
  }

  // 2. Sitrus Berry 50/100g boundary soundness (101/201 -> 50/100g, no eat).
  {
    const p1 = pad([
      mon('Clefable', 'Unaware', 'Babiri Berry', ['Amnesia', 'Protect'], { hp: 32, def: 16 }, 'Calm'),
      mon('Eelektross', 'Levitate', 'Eelektrossite', ['Super Fang', 'Protect'], { hp: 16, spe: 4 }, 'Modest'),
    ]);
    const p2 = pad([
      mon('Farigiraf', 'Armor Tail', 'Sitrus Berry', ['Nasty Plot', 'Protect'], { hp: 6, spe: 0 }, 'Hardy'),
      mon('Slowbro', 'Regenerator', 'Slowbronite', ['Protect'], { hp: 32 }, 'Bold'),
    ]);
    const { observed, inf } = await playClosed([p1, p2], [['move 1, move 1 1', 'move 1, move 1']]);
    assert.equal(inf.complete, true);
    assert(observed.includes('|-damage|p2a: Farigiraf|50/100g'));
    assert(!observed.some(l => l.includes('Sitrus Berry')));
    const fEq = inf.equipment.get('p2:0');
    assert(fEq.items.some(x => toID(x) === 'sitrusberry'), 'Sitrus Berry at 50/100g boundary must not be refuted');
    assert(containsSpread(inf.knowledge.get('p2:0'), p2[0].evs, p2[0].nature));
  }

  // 3. Stage 2B correlated item partitioning on Miracle Seed Rillaboom.
  {
    const p1 = pad([
      mon('Snorlax', 'Thick Fat', 'Chople Berry', ['Amnesia', 'Protect'], { hp: 32, def: 16, spd: 18 }, 'Impish'),
      mon('Clefable', 'Unaware', 'Babiri Berry', ['Protect'], { hp: 32 }, 'Calm'),
    ]);
    const p2 = pad([
      mon('Rillaboom', 'Grassy Surge', 'Miracle Seed', ['Grassy Glide', 'Protect'], { hp: 16, atk: 32, spe: 18 }, 'Adamant'),
      mon('Slowbro', 'Regenerator', 'Slowbronite', ['Protect'], { hp: 32 }, 'Bold'),
    ]);
    const { inf } = await playClosed([p1, p2], [['move 1, move 1', 'move 1 1, move 1']]);
    assert.equal(inf.complete, true);
    const rEq = inf.equipment.get('p2:0');
    assert(rEq.items.some(x => toID(x) === 'miracleseed'));
    assert(containsSpread(inf.knowledge.get('p2:0'), p2[0].evs, p2[0].nature));
    assert(rEq.classes?.length >= 2, 'Miracle Seed vs Choice Band/inert items must partition into correlated classes');
    const msCls = rEq.classes.find(c => c.items.some(x => toID(x) === 'miracleseed'));
    assert(msCls && containsSpread(msCls.knowledge, p2[0].evs, p2[0].nature));
  }
  // The guessed ability reads source HP. The actual one need not. Across
  // all possible natures, an inert item cannot produce this damage.
  {
    const { teams, turns, formatid } = falseFixtures.closed.find(f => f.id === 'closed-incut-correlated-equipment');
    const { inf } = await playClosed(teams, turns, formatid);
    assert(inf.complete);
    assert(!inf.equipment.get('p2:0').items.some(item => toID(item) === 'assaultvest'));
    // The oracle excludes the same allocation under Adamant for both
    // the attacker (exact target HP) and the defender (percentage HP).
    for (const [i, real] of teams[1].slice(0, 2).entries()) {
      const eq = inf.equipment.get(`p2:${i}`);
      const cls = eq.classes.find(c => c.items.includes(real.item) && c.abilities.includes(real.ability));
      assert(cls && containsSpread(cls.knowledge, real.evs, real.nature), real.species);
      assert(!containsSpread(cls.knowledge, real.evs, 'Adamant'), real.species);
    }
    // From the other screen the same hit goes through move preparation.
    // The true item and nature must still have a witness after the union.
    const reverse = await playClosed(teams, turns, formatid, { channel: 2 });
    const real = teams[0][0];
    const cls = reverse.inf.equipment.get('p1:0').classes.find(c => c.items.includes(real.item) && c.abilities.includes(real.ability));
    assert(cls && containsSpread(cls.knowledge, real.evs, real.nature));
    assert(!containsSpread(cls.knowledge, real.evs, 'Modest'));
  }
  // A power callback that reads neither HP nor a stat still needs
  // separate damage support for the attacking natures.
  {
    const { teams, turns, formatid } = falseFixtures.closed.find(f => f.id === 'closed-incut-choice-and-life-orb');
    const { inf } = await playClosed(teams, turns, formatid, { channel: 2 });
    const real = teams[0][0];
    const cls = inf.equipment.get('p1:0').classes.find(c => c.items.includes(real.item) && c.abilities.includes(real.ability));
    assert(cls && containsSpread(cls.knowledge, real.evs, real.nature));
    assert(!containsSpread(cls.knowledge, real.evs, 'Adamant'));
  }
  // A prior hit changes the source HP a power callback reads. The
  // public HP display leaves several possibilities. Keep the planted
  // spread under its item and reject an inert alternative.
  {
    const f = falseFixtures.audit.find(f => f.id === 'spectator-source-hp-eruption');
    const real = { ...f.teams[0][0], ability: 'Drought', item: 'Charcoal', nature: 'Modest', evs: { hp: 16, spa: 32, spd: 18 } };
    // The second source also reads HP while modifying the attacking stat.
    const dual = { ...real, name: 'Typhlosion-Hisui', species: 'Typhlosion-Hisui', ability: 'Blaze' };
    for (const source of [real, dual]) {
      const team = pad([source, { ...f.teams[0][1], item: 'Gengarite' }]);
      const { inf, observed } = await playClosed([team, f.teams[1]], f.turns, f.formatid, { channel: 2 });
      assert(inf.complete);
      const eq = inf.equipment.get('p1:0');
      const cls = eq.classes.find(c => c.items.includes(source.item) && c.abilities.includes(source.ability));
      assert(cls && containsSpread(cls.knowledge, source.evs, source.nature));
      if (source === real) {
        assert(observed.some(l => l.startsWith('|-damage|p1a: Torkoal|68/100')));
        assert(!eq.items.includes('Heatranite'));
      } else {
        assert(observed.some(l => l.startsWith('|-damage|p1a: Typhlosion|69/100')));
        assert(!containsSpread(cls.knowledge, source.evs, 'Adamant'));
      }
    }
  }
  // An earlier activation by a teammate can hide the tested item's own
  // line. The unchanged replay must still admit both actual sets.
  {
    const { teams, turns, formatid } = falseFixtures.closed.find(f => f.id === 'closed-incut-sitrus-boundary');
    const { inf } = await playClosed(teams, turns, formatid);
    assert(inf.complete);
    for (const [i, excluded] of [['Assault Vest', 'Flame Orb'], ['Life Orb', 'Toxic Orb']].entries()) {
      const eq = inf.equipment.get(`p2:${i}`);
      const real = teams[1][i];
      for (const item of excluded) assert(!eq.items.includes(item), `${real.species} should exclude ${item}`);
      assert(eq.classes.some(c => c.items.includes(real.item) && c.abilities.includes(real.ability)
        && containsSpread(c.knowledge, real.evs, real.nature)));
    }
  }
  // Both Salamence can announce their abilities in either order. The
  // additional item line appears under both permutations.
  {
    const f = falseFixtures.closedCorpus.find(f => f.id === 'closed-corpus-flinch-damage');
    const { inf } = await playClosed(f.teams, f.turns, f.formatid, { ...f, channel: 2 });
    const lead = inf.equipment.get('p1:0');
    assert(!lead.items.includes('Adrenaline Orb'));
    const real = f.teams[0][0];
    assert(lead.classes.some(c => c.items.includes(real.item) && c.abilities.includes(real.ability)
      && containsSpread(c.knowledge, real.evs, real.nature)));
  }
  // The replay, both members of the pair and the oracle's exclusions
  // are independent of what the inference happened to keep.
  const checkFirstTurn = async (id, view, rejected, matched = 1) => {
    const rows = [];
    for await (const row of closedMimicCases({
      dirs: [path.resolve('recordings/showdown/others-open')],
      only: new Set([`mimic:${id}`]), views: new Set([view]), turns: 1, itemPairLimit: 16,
    })) rows.push(row);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.checked, 17, row.error || row.skipped);
    assert(!row.plantedRegression && !row.lateLoads && row.matched >= matched && row.rejected >= rejected);
    assert.deepEqual(row.soundnessErrors, []);
    assert.deepEqual(row.falsePositives, []);
  };
  // Both changed items can activate. Later lines from the second
  // holder must not mask the first one's verified announcement.
  await checkFirstTurn('gen9championsvgc2026regmdbo3-2723453148', 'p2@p1/closed', 4);
  // More equipment groups than the class limit. Keep the compatible
  // groups while applying the recorded order to those that fit.
  await checkFirstTurn('gen9championsvgc2026regmdbo3-2723344483', 'p2@p1/closed', 9, 8);
  // Illusion in preview. An ability settles the first lead and a chosen
  // move settles the second. Before the move its identity stays open.
  {
    const id = 'gen9championsvgc2026regmdbo3-2723571083';
    const { lines } = loadSource(path.resolve('recordings/showdown/others-open', `${id}.json`));
    const turn = lines.slice(0, lines.indexOf('|turn|2')).filter(l => !l.startsWith('|showteam|'));
    const at = turn.findIndex(l => l.startsWith('|move|p1b:'));
    assert(at > 0);
    assert(!previewDisguiseRuledOut(turn.slice(0, at), formatid, 'p1', 5));
    assert(previewDisguiseRuledOut(turn, formatid, 'p1', 5));
    await checkFirstTurn(id, 'p1@p2/closed', 12);
  }
  console.log('PASS: closed Stage 2 checks choice locks, Item Clause, teammate activations and shuffled leads while keeping the real sets.');
}

async function checkFront3EvidenceHooks(dex, formatid) {
  const member = (species, ability, moveList, evs = {}, held = '', nature = 'Hardy') => ({
    name: species, species, ability, item: held, moves: moveList, evs, nature, gender: 'M', level: 50,
  });
  const bench = [
    member('Torkoal', 'Shell Armor', ['Protect']), member('Pelipper', 'Keen Eye', ['Protect']),
    member('Raichu', 'Static', ['Protect']), member('Clefable', 'Cute Charm', ['Protect']),
  ];
  const playRaw = async (teams, turns, channel = 1, fmt = formatid, seed = '1,2,3,4') => {
    const inputLog = [
      `>start ${JSON.stringify({ formatid: fmt, seed })}`,
      ...teams.map((team, i) => `>player p${i + 1} ${JSON.stringify({ name: `Player ${i + 1}`, team: Teams.pack(team) })}`),
      '>p1 team 1234', '>p2 team 1234',
      ...turns.flatMap(t => t.flatMap((c, i) => c ? [`>p${i + 1} ${c}`] : [])),
    ];
    const stream = new BattleStream({ keepAlive: true });
    const drain = (async () => { for await (const _ of stream) { /* discard */ } })();
    try {
      await stream.write(inputLog.join('\n'));
      return { inputLog, observed: battleLines(extractChannelMessages(stream.battle.log.join('\n'), [channel])[channel]) };
    } finally {
      stream.destroy();
      await drain;
    }
  };
  const applyPass = async (teams, inputLog, observed, channel = 1, extra = {}) => {
    const kn = new Map(teams.flatMap((team, s) => team.map((set, i) => [
      `p${s + 1}:${i}`, freshKnowledge(set, channel === 1 && s === 0, false, dex),
    ])));
    const pass = await evidencePass({ inputLog, observed, channel, knowledge: kn, cache: new Map(), record: true, ...extra });
    for (const r of pass.recs) if (kn.has(r.id) && !kn.get(r.id).known) intersectKnowledge(kn.get(r.id), r.keys, r.flat, r.ties);
    return { kn, pass };
  };

  // 3.1 Download def vs spd comparison
  {
    const t1 = [
      member('Gengar', 'Cursed Body', ['Night Shade', 'Clear Smog', 'Protect'], { spa: 0, spe: 32 }),
      member('Scizor', 'Swarm', ['Aerial Ace', 'Baton Pass'], { atk: 0, spe: 0 }),
      member('Porygon-Z', 'Download', ['Protect']),
      bench[0], bench[1], bench[2],
    ];
    const t2 = [
      member('Arcanine', 'Justified', ['Sunny Day'], { def: 32, spd: 0 }),
      member('Gardevoir', 'Synchronize', ['Sunny Day'], { hp: 32, def: 32, spd: 0 }),
      ...bench,
    ];
    const { inputLog, observed } = await playRaw([t1, t2], [
      ['move 1 2, move 1 2', 'move 1, move 1'],
      ['move 2 2, move 2', 'move 1, move 1'],
      ['switch 3', null],
    ]);
    const { kn, pass } = await applyPass([t1, t2], inputLog, observed);
    assert(pass.events.some(e => e.what.includes('Download')));
    assert(containsSpread(kn.get('p2:0'), { def: 32, spd: 0 }, 'Hardy'));
    assert(!containsSpread(kn.get('p2:0'), { def: 0, spd: 32 }, 'Hardy'));
  }

  // 3.2 Grassy Terrain non-heal cutoff gate
  {
    const t1 = [member('Rillaboom', 'Grassy Surge', ['Grassy Glide', 'Protect']), bench[0], bench[1], bench[2]];
    const t2 = [member('Snorlax', 'Thick Fat', ['Sunny Day'], { hp: 16, def: 16 }), bench[3], bench[1], bench[2]];
    const { inputLog, observed } = await playRaw([t1, t2], [['move 1 1, move 1', 'move 1, move 1']]);
    const noHealObs = observed.filter(l => !/^\|-heal\|p2a: Snorlax\|.*Grassy Terrain/.test(l));
    assert(noHealObs.length < observed.length);
    const { pass } = await applyPass([t1, t2], inputLog, noHealObs);
    assert(pass.events.some(e => e.what === 'Grassy Terrain did not heal Snorlax'), 'Grassy Terrain non-heal cutoff should fire');
  }

  // 3.3 Figy Berry nature cut (21 -> 4 -Atk natures)
  {
    const fmt = `${formatid}@@@+Figy Berry`;
    const benchClosed = [
      member('Gengar', 'Cursed Body', ['Protect'], { spe: 32 }, 'Gengarite', 'Timid'),
      member('Charizard', 'Solar Power', ['Protect'], { spa: 32 }, 'Charizardite Y', 'Timid'),
      member('Baxcalibur', 'Thermal Exchange', ['Protect'], { atk: 32 }, 'Baxcalibrite', 'Adamant'),
      member('Tyranitar', 'Sand Stream', ['Protect'], { atk: 32 }, 'Tyranitarite', 'Adamant'),
    ];
    const t1 = [
      member('Incineroar', 'Intimidate', ['Endure', 'Protect'], { hp: 16, def: 16, spd: 16, spe: 10 }, 'Figy Berry', 'Modest'),
      member('Annihilape', 'Defiant', ['Close Combat', 'Protect'], { atk: 32, spe: 32 }, 'Life Orb', 'Adamant'),
      ...benchClosed,
    ];
    const t2 = [
      member('Incineroar', 'Intimidate', ['Endure', 'Protect'], { hp: 16, def: 16, spd: 16, spe: 0 }, 'Figy Berry', 'Bold'),
      member('Annihilape', 'Defiant', ['Close Combat', 'Protect'], { atk: 32, spe: 28 }, 'Life Orb', 'Adamant'),
      ...benchClosed,
    ];
    const { observed } = await playRaw([t1, t2], [['move 1, move 1 1', 'move 1, move 1 1']], 1, fmt);
    const read = setsFromLog(observed, 'p2', fmt, { standIn: true, channel: 1 }).sets;
    const inf = await inferSpreads({
      formatid: fmt, sets: [t1, read], known: [true, false],
      playerNames: ['Player 1', 'Player 2'], observed, channel: 1, sampleSeed: 1, threads: 1,
      usage: usageSpreads()?.spreads || null,
    });
    assert.equal(inf.complete, true);
    const liveNatures = [...inf.knowledge.get('p2:0').natures].filter(([, sub]) => spreadsLeft(sub) > 0).map(([n]) => n).sort();
    assert.deepEqual(liveNatures, ['Bold', 'Calm', 'Modest', 'Timid']);
    assert(containsSpread(inf.knowledge.get('p2:0'), t2[0].evs, 'Bold'));
  }

  // 3.4A Clangorous Soul (M=200 at 33/100) and Belly Drum (cutoff) self-HP thresholds
  {
    const t1 = [
      member('Kommo-o', 'Overcoat', ['Dragon Claw', 'Clangorous Soul', 'Protect'], { atk: 20, spe: 32 }, 'Dragon Fang'),
      member('Gengar', 'Cursed Body', ['Night Shade', 'Protect'], { spe: 28 }),
      ...bench,
    ];
    const t2 = [
      member('Samurott', 'Shell Armor', ['Copycat', 'Swords Dance'], { hp: 30 }),
      member('Slowbro', 'Oblivious', ['Protect']),
      ...bench,
    ];
    const { inputLog, observed } = await playRaw([t1, t2], [
      ['move 1 1, move 1 1', 'move 2, move 1'],
      ['move 2, move 2', 'move 1, move 1'],
    ]);
    const { kn } = await applyPass([t1, t2], inputLog, observed);
    assert(containsSpread(kn.get('p2:0'), { hp: 30 }, 'Hardy'));
    assert(!containsSpread(kn.get('p2:0'), { hp: 31 }, 'Hardy'));
  }
  {
    const t1 = [member('Gengar', 'Cursed Body', ['Night Shade'], { spe: 32 }), bench[0], bench[1], bench[2]];
    const t2 = [member('Azumarill', 'Thick Fat', ['Belly Drum'], { hp: 16 }), bench[3], bench[1], bench[2]];
    const { inputLog, observed } = await playRaw([t1, t2], [['move 1 1, move 1', 'move 1, move 1']]);
    const drumAt = observed.findIndex(l => l.startsWith('|move|p2a: Azumarill|Belly Drum'));
    const failObs = [...observed.slice(0, drumAt + 1), '|-fail|p2a: Azumarill', '|turn|2'];
    const { kn, pass } = await applyPass([t1, t2], inputLog, failObs);
    assert(pass.events.some(e => e.what === 'Azumarill had too little HP for Belly Drum'));
    assert(!containsSpread(kn.get('p2:0'), { hp: 16 }, 'Hardy'));
  }

  // 3.4B Multi-hit Berserk threshold gate
  {
    const t1 = [
      member('Farigiraf', 'Armor Tail', ['Twin Beam'], { spa: 32, spe: 32 }, 'Life Orb', 'Modest'),
      bench[0], bench[1], bench[2],
    ];
    const t2 = [member('Drampa', 'Berserk', ['Sunny Day'], { hp: 16, spd: 0 }), bench[3], bench[1], bench[2]];
    const { inputLog, observed } = await playRaw([t1, t2], [['move 1 1, move 1', 'move 1, move 1']]);
    const full = await applyPass([t1, t2], inputLog, observed);
    assert(containsSpread(full.kn.get('p2:0'), { hp: 16, spd: 0 }, 'Hardy'));
    const noBerserkObs = observed.filter(l => !/Berserk|\|-boost\|p2a: Drampa\|spa\|1/.test(l));
    const cut = await applyPass([t1, t2], inputLog, noBerserkObs);
    assert(cut.pass.events.some(e => e.what === 'Berserk did not fire on Drampa'));
    assert(!containsSpread(cut.kn.get('p2:0'), { hp: 16, spd: 0 }, 'Hardy'));
  }

  // 3.5 Multi-hit Shell Bell sameVictim coupling
  {
    const f = falseFixtures.audit.find(x => x.id === 'spectator-multihit-shell-bell');
    const { inputLog, observed } = await playRaw(f.teams, f.turns, 1, formatid, f.seed);
    const { kn, pass } = await applyPass(f.teams, inputLog, observed, 1);
    assert(pass.events.some(e => e.what === 'Shell Bell on Dragonite'));
    assert(containsSpread(kn.get('p2:0'), { hp: 16, def: 16 }, 'Hardy'));
    assert(!containsSpread(kn.get('p2:0'), { hp: 32, def: 12 }, 'Hardy'));
  }
  console.log('PASS: Front 3 evidence hooks pass Download, Grassy Terrain, Figy Berry, Clangorous Soul, Belly Drum, Berserk, and multi-hit Shell Bell.');
}

checkReseatingMoves('', runtimeDex);
checkReseatingMoves(path.join('mods', format.mod), championsDex);
console.log('PASS: loopback configuration and format verification successful.');
// The CLI regression injects a late load in this setup replay. Let that
// subprocess fail here before it repeats the inference checks.
checkOracleNodeLimit();
console.log('PASS: oracle parity uses the original node cutoff, including after a late simulator load.');
checkStarCutoffs();
checkFlatProfiles();
checkKeyedPairTies();
checkTeamConsistency();
checkPriorityStandIns(championsDex, format.id);
await checkUnshownMoveCategory(championsDex, format.id);
await checkIndependentClosedProof(championsDex, format.id);
await checkClosedMovePreparation(championsDex, format.id);
await checkClosedMovePreparationHp(championsDex, format.id);
await checkDrainAfterUnreadHit(championsDex, format.id);
await checkDisguisedLeadSwitchOrder(format.id);
await checkClosedStage2(championsDex, format.id);
await checkFront3EvidenceHooks(championsDex, format.id);
await checkClosedUsage(championsDex);
checkClosedItemPairs();
console.log('PASS: the closed oracle checks item swaps as whole teams and leaves revealed items fixed.');
checkCorpusChoiceProofs();
console.log('PASS: the real-game closed fixtures prove their choices from both screens.');
checkOracleCheckpointKey();
console.log('PASS: oracle checkpoint keys depend on snapshot values and preserve distinct states.');
checkOracleRestore();
console.log('PASS: the closed oracle keeps an ambiguous choice after restoring custom rules.');
checkOracleLateLoadRejection();
console.log('PASS: late loads invalidate rejected preview pairs and unfinished exclusions.');
checkOracleChoiceOrder();
console.log('PASS: screening preserves replay choice order across the fixtures.');
checkOracleDecisionOrder();
console.log('PASS: both oracle searches keep choice alternatives ahead of sibling dice.');
checkOracleReferenceText();
console.log('PASS: the oracle keeps a witness with a reference-shaped player name.');
execFileSync(process.execPath, ['--experimental-test-module-mocks', '--test', path.join(__dirname, 'lib/check-oracle-cli.mjs')], { stdio: 'inherit' });
if (process.platform !== 'win32') {
  execFileSync(process.execPath, ['--test', path.join(__dirname, 'lib/check-score-queue.mjs')], { stdio: 'inherit' });
}
console.log(`Oracle checks: ${simulatorLoadCount()} unexpected late module loads.`);
for (const [i, checked] of (await Promise.all(formats)).entries()) {
  process.stdout.write(checked.said);
  assert(checked.code === 0, `share ${i + 1} of ${formats.length} of scripts/lib/check-formats.mjs failed`);
}
