import assert from 'node:assert/strict';
import { unshownBy } from '../inference/replay-search.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played }) => {
  // Garchomp has 44/372 left when it shows 11%. Its last transfer
  // must still let Whimsicott reach the 34% that the replay shows.
  const play = channel => played('gen9championsnationaldex', [
    [{ species: 'Whimsicott', ability: 'Prankster', item: 'Focus Sash', nature: 'Modest', evs: { hp: 2, spa: 32 }, moves: ['Moonblast', 'Leech Seed'] }],
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { hp: 8, atk: 32 }, moves: ['Poison Jab', 'Swords Dance'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 2']], channel);
  const game = play(0), turns = splitTurns(battleLines(game.observed));
  const losses = play(2).observed.filter(line => line.startsWith('|-damage|p2a:')).map(line => parseInt(line.split('|')[3]));
  const [before, left] = losses, amount = before - left;
  const maxOf = side => parseInt(play(side).observed.find(line => line.startsWith('|switch|p' + side)).split('|')[4]);
  const ours = maxOf(1), max = maxOf(2);
  assert.equal(left, 44);
  assert(turns[2].some(line => line.startsWith('|-damage|p2a: Garchomp|11/100')));
  assert(turns[3].some(line => line.startsWith('|-heal|p1a: Whimsicott|34/100')));
  const wrong = unshownBy(game.formatid, game.sets[0][0], new Map(), { side: 'p1', name: 'Whimsicott' }, turns);
  const missed = value => wrong(ours, new Map([['p2 Garchomp', { amount, max: value }]]));
  assert.equal(missed(max), 0);
  assert(missed(max - 50) > 0);
};
