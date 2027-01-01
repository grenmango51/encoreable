import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { SHARE_FIRST } from '../historical-printing.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

// What a replay prints of someone's HP leaves only some maxima. Read off a trial with another one (`other`), which is
// held to the replay, the lines have to tell it from the battle's own: that one prints them all.
const BATTLES = [
  { why: 'A second layer of Spikes takes another share than the first', formatid: 'gen9ou', choices: [['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 1', 'switch 2'], ['move 2', 'switch 2']], who: 'Raichu', other: [{}, { evs: { hp: 4 } }],
    teams: [[{ species: 'Skarmory', ability: 'Sturdy', moves: ['Spikes', 'Iron Defense'] }], [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }, { species: 'Raichu', ability: 'Static', evs: { hp: 252 }, moves: ['Agility'] }]] },
  { why: 'A berry that heals the same under any maximum tells them apart by what it is a share of', formatid: 'gen3ou', choices: [['move 1', 'move 1']], who: 'Breloom', other: [{}, { evs: { hp: 4 } }],
    teams: [[{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }], [{ species: 'Breloom', gender: 'M', ability: 'Effect Spore', item: 'Sitrus Berry', moves: ['Bulk Up'], evs: { hp: 252 } }]] },
  { why: 'So does a hit that always takes the same', formatid: 'gen3ou', choices: [['move 1', 'move 1']], who: 'Breloom', other: [{}, { evs: { hp: 4 } }],
    teams: [[{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }], [{ species: 'Breloom', gender: 'M', ability: 'Effect Spore', moves: ['Bulk Up'], evs: { hp: 252 } }]] },
  { why: 'The last HP that a Focus Sash leaves shows as a share', formatid: 'gen9nationaldex', choices: [['move 1', 'move 1']], who: 'Rattata', other: [{}, { ivs: { hp: 31 } }],
    teams: [[{ species: 'Lucario', ability: 'Inner Focus', moves: ['Close Combat'] }], [{ species: 'Rattata', ability: 'Run Away', item: 'Focus Sash', level: 50, evs: { atk: 5 }, ivs: { hp: 0 }, moves: ['Tackle'] }]] },
  { why: 'And so does the one that Sturdy leaves', formatid: 'gen9nationaldex', choices: [['move 1', 'move 1']], who: 'Onix', other: [{}, { ivs: { hp: 31 } }],
    teams: [[{ species: 'Lucario', ability: 'Inner Focus', moves: ['Close Combat'] }], [{ species: 'Onix', ability: 'Sturdy', level: 45, evs: { atk: 5 }, ivs: { hp: 0 }, moves: ['Tackle'] }]] },
  { why: 'What a Leech Seed gives goes on from the one HP that was left', formatid: 'gen9ou', seed: '2,2,3,4', choices: [['move 1', 'move 1']], who: 'Breloom', other: [{}, { ivs: { hp: 20 } }],
    teams: [[{ species: 'Gardevoir', ability: 'Synchronize', moves: ['Psychic'], nature: 'Timid', evs: { spa: 252, spe: 252 } }],
      [{ species: 'Breloom', ability: 'Technician', item: 'Focus Sash', moves: ['Leech Seed'], nature: 'Adamant', evs: { atk: 252, spe: 252 }, ivs: { hp: 10 } }]] },
  { why: 'A Leech Seed gives no more than its last one had left', formatid: 'gen9championsnationaldex', choices: [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 2']], who: 'Garchomp', other: [{}, { evs: { hp: 32 } }],
    teams: [[{ species: 'Whimsicott', ability: 'Prankster', item: 'Focus Sash', nature: 'Modest', evs: { hp: 2, spa: 32 }, moves: ['Moonblast', 'Leech Seed'] }],
      [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { hp: 8, atk: 32 }, moves: ['Poison Jab', 'Swords Dance'] }]] },
  { why: 'Two that are drained give each a share of their own', formatid: 'gen9doublesou', seed: '1,2,3,8', choices: [['move 1 1, move 1', 'move 1 1, move 1'], ['move 1 2, move 1', 'move 2, move 1'], ['move 2, move 1', 'move 2, move 1']], who: 'Whimsicott', other: [{ evs: { hp: 204 } }, {}],
    teams: [[{ species: 'Whimsicott', ability: 'Prankster', item: 'Focus Sash', nature: 'Bold', moves: ['Leech Seed', 'Protect'], evs: { hp: 236, def: 252 } }, { species: 'Snorlax', ability: 'Thick Fat', nature: 'Careful', moves: ['Amnesia'], evs: { hp: 252, spd: 252 } }],
      [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Adamant', moves: ['Poison Jab', 'Swords Dance'], evs: { hp: 252, atk: 252 } }, { species: 'Slowbro', ability: 'Own Tempo', nature: 'Bold', moves: ['Calm Mind'], evs: { hp: 252, def: 252 } }]] },
  ...[[4, 52], [52, 4]].map(([hp, other]) => ({ why: `A hit that took nothing leaves the poison after it to tell (${hp})`, formatid: 'gen9ou', seed: '1,2,3,7', who: 'Eiscue', other: [{ evs: { hp: other } }, {}],
    choices: [['move 1', 'move 1'], ['switch 2', 'move 2'], ['switch 2', 'move 2'], ['move 1', 'move 3'], ['move 1', 'move 2']],
    teams: [[{ species: 'Eiscue', ability: 'Ice Face', evs: { hp }, moves: ['Agility'] }, { species: 'Gengar', ability: 'Cursed Body', moves: ['Protect'] }], [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Toxic', 'Moonlight', 'Foul Play'] }]] })),
  { why: 'Half of an odd maximum is cut down', formatid: 'gen3ou', choices: [...Array(6).fill(['move 1', 'move 2']), ['move 2', 'move 1']], who: 'Blissey', other: [{}, { evs: { hp: 160 } }],
    teams: [[{ species: 'Chansey', ability: 'Natural Cure', level: 5, moves: ['Seismic Toss', 'Calm Mind'] }], [{ species: 'Blissey', ability: 'Natural Cure', level: 5, evs: { hp: 252 }, moves: ['Soft-Boiled', 'Calm Mind'] }]] },
  { why: 'Leftovers give a sixteenth, which is no fifteenth', formatid: 'gen3ou', choices: [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1']], who: 'Skarmory', other: [{}, { evs: { hp: 0 } }],
    teams: [[{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }], [{ species: 'Skarmory', ability: 'Keen Eye', item: 'Leftovers', evs: { hp: 252 }, moves: ['Agility'] }]] },
  { why: 'What a Substitute costs is a share as well', formatid: 'gen3ou', choices: [['move 1', 'move 1']], who: 'Skarmory', other: [{}, { evs: { hp: 4 } }],
    teams: [[{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }], [{ species: 'Skarmory', ability: 'Keen Eye', evs: { hp: 252 }, moves: ['Substitute'] }]] },
  { why: 'Stealth Rock takes a share that goes by the type', formatid: 'gen9nationaldex', choices: [['move 1', 'move 1'], ['move 2', 'switch 2']], who: 'Moltres', other: [{}, { evs: { hp: 0 } }],
    teams: [[{ species: 'Skarmory', ability: 'Sturdy', moves: ['Stealth Rock', 'Iron Defense'] }], [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }, { species: 'Moltres', ability: 'Pressure', evs: { hp: 4 }, moves: ['Agility'] }]] },
  { why: 'A Big Root gives more than was taken', formatid: 'gen9nationaldex', choices: [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1']], who: 'Abomasnow', other: [{ evs: { hp: 4 } }, {}],
    teams: [[{ species: 'Abomasnow', ability: 'Soundproof', item: 'Big Root', evs: { hp: 252 }, moves: ['Leech Seed', 'Swords Dance'] }], [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }]] },
  // Until 25 June 2025 exactly 7% was printed as 8, which the format's name then says.
  { why: 'The percentages are those of the day', formatid: `gen3ou@@@${SHARE_FIRST}`, choices: [['move 1', 'move 1'], ...Array(4).fill(['move 2', 'move 1'])], who: 'Aerodactyl', other: [{}, { evs: { hp: 120 } }],
    teams: [[{ species: 'Blissey', ability: 'Natural Cure', moves: ['Toxic', 'Calm Mind'] }], [{ species: 'Aerodactyl', ability: 'Pressure', evs: { hp: 4 }, moves: ['Agility'] }]] },
];

export default async ({ played, heldTo, refused }) => {
  for (const { why, formatid, teams, choices, who, other, seed = '1,2,3,4' } of BATTLES) {
    const all = teams.map(team => `team ${team.map((_, i) => i + 1).join('')}`), preview = Dex.formats.getRuleTable(Dex.formats.get(formatid)).has('teampreview');
    const game = played(formatid, teams, preview ? all : [], choices, 0, seed);
    const sets = game.sets.map((team, s) => team.map(set => (set.species === who || teams[s].length < 2 ? { ...set, evs: { ...set.evs, ...other[s].evs }, ivs: { ...set.ivs, ...other[s].ivs } } : set)));
    const read = await heldTo(game, sets);
    assert.deepEqual(refused(read, game.sets), [], why);
    assert(refused(read, sets).length, `${why}: nothing tells the two apart`);
  }
};
