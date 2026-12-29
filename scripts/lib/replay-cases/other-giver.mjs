import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { learnShares, unshownBy } from '../inference/replay-search.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Garchomp loses 52 HP between two 49 HP transfers from Slowbro.
  // Ignoring that first donor makes several smaller maxima look right.
  const play = (channel, hp = 252) => played('gen9doublesou', [
    [{ species: 'Whimsicott', ability: 'Prankster', item: 'Focus Sash', nature: 'Bold',
      moves: ['Leech Seed', 'Protect'], evs: { hp: 236, def: 252 } },
      { species: 'Snorlax', ability: 'Thick Fat', nature: 'Careful', moves: ['Amnesia'], evs: { hp: 252, spd: 252 } }],
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Adamant', moves: ['Poison Jab', 'Swords Dance'], evs: { hp, atk: 252 } },
      { species: 'Slowbro', ability: 'Own Tempo', nature: 'Bold', moves: ['Calm Mind'], evs: { hp: 252, def: 252 } }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 1, move 1'], ['move 1 2, move 1', 'move 2, move 1'],
    ['move 2, move 1', 'move 2, move 1']], channel, '1,2,3,8');
  const game = play(0), shares = new Map(), turns = splitTurns(battleLines(game.observed));
  const read = () => unshownBy(game.formatid, game.sets[0][0], shares, { side: 'p1', name: 'Whimsicott' }, turns);
  const given = new Map([['p2 Slowbro', { max: 394, amount: 49 }]]);
  learnShares(shares, play(-1).observed, Dex);
  const wrong = read();
  assert.equal(wrong(320, given), 0);
  assert(wrong(312, given) > 0);
  // A different loss on another trial makes the shortcut unavailable.
  learnShares(shares, play(-1, 0).observed, Dex);
  assert.equal(read()(312, given), 0);
};
