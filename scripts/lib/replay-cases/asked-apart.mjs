import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

// To ask how fast one is can take a draw itself: two Unaware of one Speed are asked about its boosts in an
// order drawn for them. What the reader asks in between leaves the dice of the play where they were.
export default async ({ played }) => {
  const clefable = { species: 'Clefable', ability: 'Unaware', moves: ['Cosmic Power'] }, both = 'move 1, move 1 2';
  const play = def => played('gen9doublesou', [
    [clefable, { species: 'Garchomp', ability: 'Rough Skin', moves: ['Stone Edge'] }],
    [clefable, { species: 'Bronzong', ability: 'Heatproof', evs: { hp: 252, def }, moves: ['Hypnosis'] }],
  ], ['team 12', 'team 12'], Array(8).fill([both, both]), 0, '1,2,3,4');
  const game = play(252), trial = play(0), { sets } = game, [turns, other] = [game, trial].map(g => splitTurns(battleLines(g.observed)));
  const parts = turns.map((lines, turn) => lines.findIndex((line, i) => line !== other[turn][i])), turn = parts.findLastIndex(index => index > 0), index = parts[turn];
  assert(turn > 3);
  const slots = sets.flatMap((team, s) => team.map(({ name }, i) => ({ name, side: 'p' + (s + 1), s, i })));
  const { log } = await readHits({ built: trial }, slots, turns, 0, { turn, index, expected: turns[turn][index], actual: other[turn][index] });
  const drawn = lines => lines.filter(line => /^\|(move|cant|-miss|-crit|-status|-curestatus)\|/.test(line)), shown = drawn(log);
  assert(shown.length > 12);
  assert.deepEqual(shown, drawn(trial.observed).slice(0, shown.length));
};
