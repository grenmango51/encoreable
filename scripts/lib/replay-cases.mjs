/** Small battles whose teams the search has to find again, one file per topic in replay-cases/.
 * `npm run check` runs all of them: node scripts/lib/replay-cases.mjs [<topic>...] runs them, or those named, alone.
 * A file exports `battles`, a list (or a function of the helpers that returns one) of
 *   { formatid, teams, lead, choices, channel, seed, guess, most, probes, maxTrials, known }
 * and, or, a default async function of the helpers with assertions of its own. `guess(sets)` puts the
 * misleading start into the sets read off the log, which otherwise get their true ability, nature, EVs and
 * moves. With `known` the search is given both teams and only the dice are open. `most` is how many rebuilds the search may take, and `maxTrials`
 * in its place how many the order that starts from common sets may take alone. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { playFuzz } from './fuzz.mjs';
import { fitHits, readHits } from './inference/hit-fit.mjs';
import { hypotheses, searchReplay } from './inference/replay-search.mjs';
import { playedAgain } from './inference/what-if.mjs';
import { inTodaysLines } from './older-logs.mjs';
import { battleLines } from './protocol.mjs';
import { reconstruct } from './reconstruct.mjs';
import { plantOf, plantRecipe } from './replay-plants.mjs';
import { setsFromLog } from './replay-source.mjs';
import { checkedTeam } from './replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');
const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');
const sides = ['p1', 'p2'];

// A battle between two teams, as the search is given it: only the log of one view.
export const played = (formatid, teams, lead, choices, channel, seed = '1,2,3,4') => {
  const packed = teams.map((team, s) => Teams.pack(checkedTeam(formatid,
    team.map(set => ({ nature: 'Serious', evs: { hp: 252 }, item: '', ...set })), sides[s])));
  const battle = new Battle({ formatid, seed, p1: { name: 'A', team: packed[0] }, p2: { name: 'B', team: packed[1] } });
  battle.makeChoices(...lead);
  for (const both of choices) battle.makeChoices(...both);
  const observed = inTodaysLines(extractChannelMessages(battle.log.join('\n'), [channel])[channel]);
  const inputLog = battle.inputLog.slice();
  battle.destroy();
  return { formatid, observed, channel, inputLog, sets: packed.map(team => Teams.unpack(team)), playerNames: ['A', 'B'],
    sampleSeed: 1, battleDate: null };
};
// The opening turns of a seeded battle, as a spectator sees them.
export const seeded = async (id, through) => {
  const [kind, formatid] = id.split(':'), { inputLog } = await playFuzz(plantRecipe({ formatid, n: id, varied: kind === 'fuzz', cap: plantOf(id).cap }));
  const battle = new Battle(JSON.parse(inputLog[0].slice('>start '.length))), playerNames = [];
  for (const line of inputLog) {
    const [, side, rest] = /^>(p[12]|player) (.*)$/.exec(line) || [];
    if (side !== 'player') { if (side) battle.choose(side, rest); continue; }
    const options = JSON.parse(rest.slice(3));
    battle.setPlayer(rest.slice(0, 2), options);
    playerNames.push(options.name);
  }
  const all = battleLines(extractChannelMessages(battle.log.join('\n'), [0])[0]);
  battle.destroy();
  return { formatid, known: [false, false], playerNames, observed: all.slice(0, all.indexOf(`|turn|${through + 1}`) + 1), channel: 0, battleDate: '2026-12-10', sampleSeed: 7, threads: 1 };
};
// Both teams hidden, read off the log.
export const readOff = game => sides.map(side => setsFromLog(game.observed, side, game.formatid, { standIn: true, channel: 0 }).sets);
// Where the guess a search starts from, played as it stands, parts from the replay: what makes the guess wrong.
export const parting = async options => {
  const packedTeams = hypotheses(options).teams.map((team, s) => Teams.pack(checkedTeam(options.formatid, team, sides[s], { trial: true })));
  const { report } = await reconstruct({ ...options, packedTeams, guessed: sides.filter((_, s) => !options.known[s]),
    maxProbes: 96 });
  assert(!report.complete, 'the guess is not wrong');
  return report.diffs[0];
};

// What the solver reads off a battle that was played with these sets and held to what the replay shows.
export const heldTo = async ({ formatid, inputLog, observed, channel }, sets) => {
  sets = sets.map(team => team.map(set => ({ ...set, level: set.level || 100 })));
  const { slots, training, turns, visible } = hypotheses({ formatid, known: [false, false], sets, observed }), packed = sets.map(team => Teams.pack(team));
  const { log, pins } = await playedAgain({ built: { inputLog, pins: { subs: {} } } }, packed, visible, channel, true);
  // Where the hold put two as fast as one another in order, its dice go with the commands.
  const subs = Object.entries(pins.subs).map(([at, face]) => `${at}=${face}`), lines = extractChannelMessages(log.join('\n'), [-1])[-1];
  const input = inputLog.flatMap(command => {
    const [, start, side, json] = /^(>player p([12]) )(.*)$/.exec(command) || [];
    return start ? start + JSON.stringify({ ...JSON.parse(json), team: packed[side - 1] }) : command.startsWith('>start') && subs.length ? [command, `>rng at ${subs.join(' ')}`] : command;
  });
  const read = await readHits({ sets, built: { inputLog: input, pins, log: lines, held: true } }, slots, turns, channel, { turn: turns.length - 1, index: turns.at(-1).length }, {}, visible);
  return { ...read, formatid, training, turns, held: lines, shows: inTodaysLines(extractChannelMessages(log.join('\n'), [channel])[channel]) };
};
// The lines and orders that cannot have come from these sets, by such a reading.
export const refused = ({ formatid, training, turns, hits, ranks, paces, chains, splits }, sets) => {
  const model = new Battle({ formatid });
  try {
    const { wrong } = fitHits(model, hits, sets.map(team => team.map(set => ({ ...set, level: set.level || 100 }))), { training, near: true, steps: 0, fixed: () => true, ranks, paces, chains, splits });
    return wrong.map(({ order, turn, index, whole }) => order || whole?.name || turns[turn][index]);
  } finally { model.destroy(); }
};

const others = ['Venusaur Overgrow', 'Charizard Blaze', 'Pidgeot Keen Eye', 'Arbok Intimidate'].map(both => both.split(/ (.*)/));
const helpers = { played, seeded, readOff, parting, searchReplay, heldTo, refused,
  // Teammates that stay in the back, for the formats that want a full team.
  spare: { species: 'Pinsir', ability: 'Hyper Cutter', evs: { hp: 32 }, moves: ['Protect'] },
  bench: others.map(([species, ability]) => ({ species, ability, evs: { hp: 32 }, moves: ['Protect'] })) };

export async function solve({ formatid, teams, lead, choices, channel = 0, seed, guess, maxTrials, most = maxTrials, probes = Infinity, known = false }) {
  const game = played(formatid, teams, lead, choices, channel, seed), sets = known ? structuredClone(game.sets) : readOff(game).map((team, s) => team.map((set, i) => {
    const { ability, nature, evs, moves } = game.sets[s][i];
    return Object.assign(set, { ability, nature, evs, moves });
  }));
  // A hidden side starts from the spreads people run: a guess of other ones is what the search begins with.
  const spreads = () => sets.map(team => team.map(({ evs, nature }) => JSON.stringify({ ...evs, nature }))), was = spreads();
  guess?.(sets);
  const pinStart = new Map(spreads().flatMap((team, s) => team.flatMap((used, i) => used === was[s][i] ? [] : [[`p${s + 1}:${i}`, { used: JSON.parse(used) }]])));
  const { built, work } = await searchReplay({ ...game, sets, known: [known, known], maxTrials, pinStart });
  assert(built.report.complete && work.rebuilds <= most && work.probes <= probes,
    `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds} ${work.probes}`);
  return work;
}

export async function runCases(only = [], mine = () => true) {
  const dir = new URL('./replay-cases/', import.meta.url);
  const topics = fs.readdirSync(dir).filter(file => file.endsWith('.mjs')).map(file => path.basename(file, '.mjs')).sort();
  for (const name of only) assert(topics.includes(name), `no such topic: ${name}`);
  const runOne = async topic => {
    const { battles = [], default: more } = await import(new URL(`${topic}.mjs`, dir)), work = [];
    try {
      for (const battle of typeof battles === 'function' ? battles(helpers) : battles) work.push((await solve(battle)).rebuilds);
      await more?.(helpers);
    } catch (error) { error.message = `${topic}: ${error.message}`; throw error; }
    console.log(`PASS: ${topic}.${work.length ? ` Rebuilds: ${work.join(', ')}.` : ''}`);
  };
  const queueDir = !only.length && process.argv.find(a => a.startsWith('--case-queue='))?.slice(13);
  if (queueDir) {
    const ordered = JSON.parse(fs.readFileSync(path.join(queueDir, 'topics.json'), 'utf8'));
    for (let i = 0; i < ordered.length; i++) {
      try { fs.writeFileSync(path.join(queueDir, String(i)), '', { flag: 'wx' }); }
      catch (err) { if (err.code === 'EEXIST') continue; throw err; }
      await runOne(ordered[i]);
    }
    return;
  }
  for (const topic of only.length ? only : topics) {
    if (!mine()) continue;
    await runOne(topic);
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) await runCases(process.argv.slice(2));
