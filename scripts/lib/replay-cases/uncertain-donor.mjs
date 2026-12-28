import assert from 'node:assert/strict';
import { battleLines } from '../protocol.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default ({ played }) => {
  // The same first contact, even from a player's side, reveals who
  // holds the item now but not which team brought it.
  for (const channel of [0, 1, 2]) {
    const play = own => played('gen9ou', [
      [{ species: 'Vivillon', ability: 'Shield Dust', item: own ? 'Sticky Barb' : '', moves: ['Pounce'] }],
      [{ species: 'Alomomola', ability: 'Regenerator', item: own ? '' : 'Sticky Barb', moves: ['Wish'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], channel);
    const game = play(false);
    assert.deepEqual(battleLines(game.observed), battleLines(play(true).observed));
    assert(game.observed.some(l => l.endsWith('|[from] item: Sticky Barb')));
    for (const side of ['p1', 'p2']) {
      const [set] = setsFromLog(game.observed, side, game.formatid, { channel }).sets;
      assert.equal(set.boxes.item, 'assumed');
      assert(set.boxes.assumedItems.includes('Sticky Barb'));
    }
  }
  // An unhurt turn with the previous ability cannot prove an empty slot.
  const game = played('gen9ou', [
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', moves: ['Protect', 'Draining Kiss'] }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Calm Mind', 'Skill Swap'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
  assert(game.observed.some(l => l.endsWith('|[from] item: Sticky Barb')));
  for (const side of ['p1', 'p2']) {
    const [set] = setsFromLog(game.observed, side, game.formatid).sets;
    assert.equal(set.boxes.item, 'assumed');
  }
};
