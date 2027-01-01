import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { otherRecipients } from '../inference/replay-search.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played }) => {
  // Glimmora feeds Meganium, then Frosmoth. Only Frosmoth's later
  // payment to Abomasnow distinguishes these two histories.
  const play = (item, first, others) => played('gen9ou', [
    [{ species: 'Meganium', ability: 'Overgrow', moves: ['Substitute', 'Leech Seed'], item, evs: { hp: first, def: 4 } },
      { species: 'Frosmoth', ability: 'Ice Scales', moves: ['Quiver Dance'], evs: { hp: others, def: 4 } }],
    [{ species: 'Glimmora', ability: 'Corrosion', moves: ['Stealth Rock'], evs: { hp: others, def: 4 } },
      { species: 'Abomasnow', ability: 'Soundproof', moves: ['Substitute', 'Leech Seed'], evs: { hp: 252 } }],
  ], ['team 12', 'team 12'], [
    ['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'move 1'],
    ['move 1', 'switch 2'], ['move 1', 'move 1'], ['move 1', 'move 2'],
  ], 0, '1,2,3,7');
  const game = play('Big Root', 160, 0), guess = play('', 0, 128);
  const a = battleLines(game.observed), b = battleLines(guess.observed);
  const at = a.findIndex((line, i) => line !== b[i]);
  assert.equal(a[at], '|-heal|p2a: Abomasnow|85/100|[silent]');
  assert.equal(b[at], '|-heal|p2a: Abomasnow|86/100|[silent]');
  const slotsOf = game => game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const slots = slotsOf(guess), turns = splitTurns(a);
  const { lines } = await readHits({ built: guess }, slots, turns, 0, { turn: 6, index: turns[6].indexOf(a[at]) });
  assert.deepEqual([...otherRecipients(lines, lines.at(-1))], [[slots[0], 2]]);

  // Two drains on the same target. The last one takes what is left,
  // so try a healing item on the first recipient too.
  const drain = (item, first, hp) => played('gen9doublesou', [
    [{ species: 'Comfey', ability: 'Triage', moves: ['Substitute', 'Draining Kiss'], item,
      nature: 'Careful', ivs: { spa: 0 }, evs: { hp: first, def: 4 } },
      { species: 'Venusaur', ability: 'Overgrow', item: 'Miracle Seed', moves: ['Substitute', 'Giga Drain'],
        nature: 'Modest', evs: { spa: 252 } }],
    [{ species: 'Azumarill', ability: 'Huge Power', moves: ['Defense Curl'], evs: { hp } },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }],
  ], ['team 12', 'team 12'], ['move 1, move 1', 'move 1, move 1', 'move 2 1, move 2 1']
    .map(choice => [choice, 'move 1, move 1 2']), 0);
  const plain = drain('', 0, 16);
  const boosted = battleLines(drain('Big Root', 252, 4).observed), bare = battleLines(plain.observed);
  const mismatch = boosted.findIndex((line, i) => line !== bare[i]);
  assert.match(boosted[mismatch], /^\|-heal\|p1b: Venusaur\|99\/100\|/);
  assert.match(bare[mismatch], /^\|-heal\|p1b: Venusaur\|100\/100\|/);
  const rounds = splitTurns(boosted);
  const team = slotsOf(plain);
  const read = await readHits({ built: plain }, team, rounds, 0, { turn: 3, index: rounds[3].indexOf(boosted[mismatch]) });
  assert.deepEqual([...otherRecipients(read.lines, read.lines.at(-1))], [[team[0], 3]]);
};
