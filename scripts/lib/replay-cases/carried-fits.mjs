import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readHits } from '../inference/hit-fit.mjs';
import { hypotheses } from '../inference/replay-search.mjs';
import { playedAgain } from '../inference/what-if.mjs';

const { Dex, Teams } = createRequire(import.meta.url)('pokemon-showdown');
const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

// A trial with other spreads, held to a battle, has to say what each hit and each share of a maximum comes to under the
// battle's own. In each of these one of them (`line`) goes by something that the reading once carried over wrongly.
const BATTLES = [
  { why: 'The cost of Struggle is cut to the nearest whole number before it is asked for', formatid: 'gen9ou', line: '[from] recoil', choices: [['move struggle', 'move 1']], other: [{ hp: 12 }, {}],
    teams: [[{ species: 'Blissey', ability: 'Natural Cure', item: 'Assault Vest', evs: { hp: 4 }, moves: ['Protect'] }], [{ species: 'Skarmory', ability: 'Sturdy', moves: ['Iron Defense'] }]] },
  { why: 'A berry can heal the same under any maximum', formatid: 'gen9ou', line: 'item: Oran Berry', choices: [['move 1', 'move 1']], other: [{}, { hp: 0 }],
    teams: [[{ species: 'Maushold', ability: 'Technician', evs: { spe: 252 }, moves: ['Super Fang'] }], [{ species: 'Skarmory', ability: 'Sturdy', item: 'Oran Berry', evs: { hp: 252 }, moves: ['Iron Defense'] }]] },
  { why: 'What a type makes of a spread hit goes by what the roll left of it', formatid: 'gen9doublesou', line: '|-damage|p2a', choices: Array(6).fill(['move 1, move 1', 'move 1, move 1']), other: [{}, { spd: 0 }],
    teams: [[{ species: 'Arcanine', ability: 'Flash Fire', moves: ['Snarl'] }, { species: 'Carbink', ability: 'Sturdy', moves: ['Iron Defense'] }],
      [{ species: 'Sylveon', ability: 'Cute Charm', evs: { spd: 252 }, moves: ['Calm Mind'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }]] },
  { why: 'Power Trick puts the one stat in the place of the other', formatid: 'gen9nationaldex', line: '|-damage|p2a', against: 'atk', choices: [['move 2', 'move 1'], ['move 1', 'move 2']], other: [{}, { atk: 0, def: 128 }],
    teams: [[{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Body Slam', 'Amnesia'] }], [{ species: 'Medicham', ability: 'Telepathy', evs: { hp: 252, atk: 252 }, moves: ['Power Trick', 'Calm Mind'] }]] },
  { why: 'The recoil off a broken Substitute goes by what the hit before left of it', formatid: 'gen9ou', line: '[from] Recoil', choices: [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 2']], other: [{ hp: 0 }, {}],
    teams: [[{ species: 'Rillaboom', ability: 'Overgrow', evs: { hp: 252 }, moves: ['Wood Hammer'] }], [{ species: 'Heatran', ability: 'Flash Fire', evs: { spe: 252, hp: 252 }, moves: ['Substitute', 'Sunny Day'] }]] },
  { why: 'Innards Out takes what its holder had left', formatid: 'gen9nationaldex', line: 'ability: Innards Out', choices: [['move 1', 'move 1'], ['move 1', 'move 1']], other: [{ hp: 252 }, { hp: 120 }],
    teams: [[{ species: 'Xurkitree', ability: 'Beast Boost', evs: { hp: 4 }, moves: ['Thunderbolt'] }], [{ species: 'Pyukumuku', ability: 'Innards Out', moves: ['Recover'] }]] },
];

export default async ({ played }) => {
  for (const { why, formatid, teams, choices, line, other, against, seed = '1,2,3,4' } of BATTLES) {
    const { inputLog, sets, observed } = played(formatid, teams, Dex.formats.getRuleTable(Dex.formats.get(formatid)).has('teampreview') ? teams.map(team => `team ${team.map((_, i) => i + 1).join('')}`) : [], choices, 0, seed);
    const read = async teams => {
      const packed = teams.map(team => Teams.pack(team)), sets = teams.map(team => team.map(set => ({ ...set, level: set.level || 100 })));
      const { slots, turns, visible } = hypotheses({ formatid, known: [false, false], sets, observed });
      const { log, pins } = await playedAgain({ built: { inputLog, pins: { subs: {} } } }, packed, visible, 0, true);
      const input = inputLog.map(command => command.replace(/^(>player p([12]) )(.*)$/, (_, start, side, json) => start + JSON.stringify({ ...JSON.parse(json), team: packed[side - 1] })));
      const held = extractChannelMessages(log.join('\n'), [-1])[-1];
      return { turns, ...await readHits({ sets, built: { inputLog: input, pins, log: held, held: true } }, slots, turns, 0, { turn: turns.length - 1, index: turns.at(-1).length }, {}, visible) };
    };
    const [own, trial] = [await read(sets), await read(sets.map((team, s) => team.map((set, i) => (i ? set : { ...set, evs: { ...set.evs, ...other[s] } }))))];
    let asked = 0;
    for (const [turn, lines] of own.turns.entries()) for (const [index, text] of lines.entries()) {
      if (!text.includes(line)) continue;
      const key = `${turn}|${index}`, [hit, guess] = [own, trial].map(({ hits }) => hits.find(x => x.key === key && x.exact?.amounts));
      const [item, its] = [own, trial].map(({ chains }) => chains.flatMap(({ max, items }) => items.map(x => ({ ...x, max }))).find(x => x.place === key));
      assert(hit || item.share, `${why}: nothing tells what ${text} goes by`);
      if (against) assert.equal(hit.against?.stat, against, why);
      // What it did is among the amounts it is said to be able to do, or the line would not go by them.
      if (hit) {
        assert(item.key && its.key, `${why}: ${text}`);
        const [is, was] = [hit, guess].map(({ raises, against, given }) => [raises?.value, against?.value, given?.value]);
        const times = (is[0] / was[0] || 1) * (was[1] / is[1] || 1) * (is[2] / was[2] || 1);
        assert.deepEqual(guess.exact.amounts(times, is, 1, hit.max, is[2]), hit.exact.amounts(1, is, 1, hit.max, is[2]), `${why}: ${text}`);
      } else assert.deepEqual([its.share(item.max)].flat(), [item.share(item.max)].flat(), `${why}: ${text}`);
      asked++;
    }
    assert(asked, why);
  }
};
