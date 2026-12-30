import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played }) => {
  // At the first maximum a simpler fraction fits both payments.
  // Showdown's original share fits the other maxima as well.
  const play = hp => played('gen9ou', [
    [{ species: 'Kommo-o', ability: 'Bulletproof', item: 'Leftovers', moves: ['Substitute', 'Clangorous Soul'], evs: { hp } }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1']], 0);
  const guess = play(52), turns = splitTurns(battleLines(guess.observed));
  const slots = guess.sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.name }));
  const read = built => readHits({ built }, slots, turns, 0, { turn: 3, index: turns[3].length });
  const missed = (await read(guess)).missedHP('p1 Kommo-o');
  for (const hp of [148, 196, 244]) {
    const other = play(hp);
    assert.deepEqual(splitTurns(battleLines(other.observed)), turns);
    assert.equal(missed((await read(other)).lines[0].max), 0);
  }
};
