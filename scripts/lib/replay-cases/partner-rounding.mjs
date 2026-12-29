import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played }) => {
  // At the first maximum several rounding rules agree. Changing
  // the recipient's HP separates them, even with no change to the user.
  const read = async hp => {
    const game = played('gen9doublesou', [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] },
        { species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] }],
      [{ species: 'Moltres-Galar', ability: 'Berserk', moves: ['Nasty Plot'], evs: { hp } },
        { species: 'Hatterene', ability: 'Magic Bounce', moves: ['Life Dew'] }],
    ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
    const turns = splitTurns(battleLines(game.observed));
    const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
    const { lines } = await readHits({ built: game }, slots, turns, 0, { turn: 2, index: 0 });
    return lines.find(l => l.kind === '-heal');
  };
  const initial = await read(252), step = initial.stay.steps[initial.step - 1];
  for (const hp of [4, 8, 12]) {
    const other = await read(hp);
    assert.deepEqual(step(other.max), [other.by, other.by]);
  }
};
