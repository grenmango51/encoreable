import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readHits } from '../inference/hit-fit.mjs';
import { hypotheses } from '../inference/replay-search.mjs';
import { playedAgain } from '../inference/what-if.mjs';
import { battleLines } from '../protocol.mjs';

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
  { why: 'Recoil off a knockout binds both maxima, also where no whole number of HP fits those of the trial', formatid: 'gen9nationaldex', line: '[from] Recoil', choices: [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1'], ['move 3', 'move 1']], other: [{}, { hp: 0 }],
    teams: [[{ species: 'Staraptor', ability: 'Intimidate', evs: { hp: 4, atk: 252 }, moves: ['Toxic', 'Work Up', 'Brave Bird'] }], [{ species: 'Breloom', ability: 'Effect Spore', evs: { hp: 252 }, moves: ['Work Up'] }]] },
  { why: 'A counter goes by the hit, and not by what the replay made that one take', formatid: 'gen9ou', line: '|-damage|p1a', choices: [['move 1', 'move 1'], ['move 1', 'move 1']], other: [{ hp: 252 }, { def: 0, hp: 128 }],
    teams: [[{ species: 'Dragonite', ability: 'Inner Focus', evs: { hp: 4 }, moves: ['Dragon Claw'] }], [{ species: 'Bastiodon', ability: 'Soundproof', evs: { hp: 252, def: 252 }, moves: ['Counter'] }]] },
  { why: 'Shed Tail costs half of the maximum, cut up', formatid: 'gen9doublesou', line: '|-damage|p1a', choices: [['move 1, move 1', 'move 1, move 1']], other: [{ hp: 8 }, {}],
    teams: [[{ species: 'Orthworm', ability: 'Earth Eater', evs: { hp: 4 }, moves: ['Shed Tail'] }, { species: 'Skarmory', ability: 'Sturdy', moves: ['Iron Defense'] }, { species: 'Umbreon', ability: 'Inner Focus', moves: ['Calm Mind'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }, { species: 'Sylveon', ability: 'Cute Charm', moves: ['Calm Mind'] }]] },
  { why: 'An amount that is named is the same under any maximum, also where that says when', formatid: 'gen9nationaldex', line: 'item: Berry Juice', choices: [['move 1', 'move 1']], other: [{}, { hp: 0 }],
    teams: [[{ species: 'Maushold', ability: 'Technician', evs: { spe: 252 }, moves: ['Super Fang'] }], [{ species: 'Skarmory', ability: 'Sturdy', item: 'Berry Juice', evs: { hp: 252 }, moves: ['Iron Defense'] }]] },
  { why: 'Poison that only the replay lets it live through takes as much as it would have', formatid: 'gen9nationaldex', line: '[from] psn', choices: [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1'], ['move 3', 'move 1']], other: [{}, { hp: 164 }],
    teams: [[{ species: 'Chansey', ability: 'Healer', moves: ['Toxic', 'Seismic Toss', 'Calm Mind'] }], [{ species: 'Alomomola', ability: 'Healer', evs: { hp: 204 }, moves: ['Wide Guard'] }]] },
  { why: 'A move that takes nothing under the maxima of the trial takes no share of them', formatid: 'gen9ou', free: true, line: '|-damage|p1a', choices: [['move 1', 'move 1']], other: [{ hp: 4 }, { hp: 252 }],
    teams: [[{ species: 'Dragonite', ability: 'Inner Focus', evs: { hp: 252 }, moves: ['Dragon Dance'] }], [{ species: 'Tauros', ability: 'Intimidate', evs: { hp: 4 }, moves: ['Endeavor'] }]] },
  { why: 'Next to nothing counts as one in Gen 3', formatid: 'gen3ou', line: '|-damage|p2a', choices: Array(14).fill(['move 1', 'move 2']), other: [{}, { hp: 0, def: 0 }],
    teams: [[{ species: 'Blissey', ability: 'Natural Cure', moves: ['Frustration'] }], [{ species: 'Milotic', ability: 'Marvel Scale', evs: { hp: 252, def: 252 }, moves: ['Protect', 'Recover'] }]] },
  { why: 'What ends on the one going out prints before the one that comes in, healed meanwhile', formatid: 'gen9ou', free: true, line: '|-damage|p2a', choices: [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 2', 'switch 2'], ['move 1', 'move 1']], other: [{}, { hp: 0 }],
    teams: [[{ species: 'Blissey', ability: 'Healer', moves: ['Seismic Toss', 'Calm Mind'] }], [{ species: 'Alomomola', ability: 'Regenerator', evs: { hp: 252 }, moves: ['Wide Guard'] }, { species: 'Great Tusk', ability: 'Protosynthesis', item: 'Booster Energy', evs: { hp: 252 }, moves: ['Bulk Up'] }]] },
  { why: 'One that fainted beside another as fast is out of the way however that tie was drawn', formatid: 'gen9doublesou', free: true, seed: '3,2,3,4', line: '|-damage|p1b', choices: [['move 1 1, move 1 1', 'move 1 2, move 1 1'], ['switch 3, pass', ''], ['move 1 1, move 1 1', 'move 1 2, move 1 2'], ['move 1 1, move 1 1', 'move 1 2, move 1 2']], other: [{}, { spe: 0 }],
    teams: [[{ species: 'Volcarona', ability: 'Flame Body', evs: { def: 4 }, moves: ['Bug Buzz'] }, { species: 'Mew', ability: 'Synchronize', evs: { hp: 252 }, moves: ['Psychic'] }, { species: 'Umbreon', ability: 'Inner Focus', moves: ['Foul Play'] }],
      [{ species: 'Hydreigon', ability: 'Levitate', evs: { spe: 252 }, moves: ['Dragon Pulse'] }, { species: 'Garchomp', ability: 'Rough Skin', evs: { atk: 252, spe: 252 }, moves: ['Stone Edge'] }]] },
];

export default async ({ played }) => {
  for (const { why, formatid, teams, choices, line, other, against, free, seed = '1,2,3,4' } of BATTLES) {
    const { inputLog, sets, observed } = played(formatid, teams, Dex.formats.getRuleTable(Dex.formats.get(formatid)).has('teampreview') ? teams.map(team => `team ${team.map((_, i) => i + 1).join('')}`) : [], choices, 0, seed);
    const read = async teams => {
      const packed = teams.map(team => Teams.pack(team)), sets = teams.map(team => team.map(set => ({ ...set, level: set.level || 100 })));
      const { slots, turns, visible } = hypotheses({ formatid, known: [false, false], sets, observed });
      const { log, pins } = await playedAgain({ built: { inputLog, pins: { subs: {} } } }, packed, visible, 0, true);
      const subs = Object.entries(pins.subs).map(([at, face]) => `${at}=${face}`);
      const input = inputLog.flatMap(command => {
        const [, start, side, json] = /^(>player p([12]) )(.*)$/.exec(command) || [];
        return start ? start + JSON.stringify({ ...JSON.parse(json), team: packed[side - 1] }) : command.startsWith('>start') && subs.length ? [command, `>rng at ${subs.join(' ')}`] : command;
      });
      const held = extractChannelMessages(log.join('\n'), [-1])[-1];
      return { turns, ...await readHits({ sets, built: { inputLog: input, pins, log: held, held: true } }, slots, turns, 0, { turn: turns.length - 1, index: turns.at(-1).length }, {}, visible) };
    };
    const [own, trial] = [await read(sets), await read(sets.map((team, s) => team.map((set, i) => (i ? set : { ...set, evs: { ...set.evs, ...other[s] } }))))];
    // The reading plays the trial once more, with the dice of the held one.
    assert.deepEqual(battleLines(extractChannelMessages(trial.log.join('\n'), [0])[0]), battleLines(observed), `${why}: played another way`);
    let asked = 0;
    for (const [turn, lines] of own.turns.entries()) for (const [index, text] of lines.entries()) {
      if (!text.includes(line)) continue;
      const key = `${turn}|${index}`, [hit, guess] = [own, trial].map(({ hits }) => hits.find(x => x.key === key && x.exact?.amounts));
      const [item, its] = [own, trial].map(({ chains }) => chains.flatMap(({ max, items }) => items.map(x => ({ ...x, max }))).find(x => x.place === key));
      assert(hit || item.share || free, `${why}: nothing tells what ${text} goes by`);
      assert.equal(Boolean(its.share), Boolean(item.share), `${why}: ${text}`);
      if (against) assert.equal(hit.against?.stat, against, why);
      // What it did is among the amounts it is said to be able to do, or the line would not go by them.
      if (hit) {
        assert(item.key && its.key, `${why}: ${text}`);
        const [is, was] = [hit, guess].map(({ raises, against, given }) => [raises?.value, against?.value, given?.value]);
        const times = (is[0] / was[0] || 1) * (was[1] / is[1] || 1) * (is[2] / was[2] || 1);
        assert.deepEqual(guess.exact.amounts(times, is, 1, hit.max, is[2]), hit.exact.amounts(1, is, 1, hit.max, is[2]), `${why}: ${text}`);
      } else if (item.share) assert.deepEqual([its.share(item.max)].flat(), [item.share(item.max)].flat(), `${why}: ${text}`);
      asked++;
    }
    assert(asked, why);
  }
};
