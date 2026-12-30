import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Ogerpon-Wellspring', ability: 'Water Absorb', item: 'Wellspring Mask', moves: ['Ivy Cudgel'] },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Curse'] }],
    [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] },
     { species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], -1);
  const dated = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1700319815' : l);
  const old = dated.map(l => l.replace('|[anim] Ivy Cudgel Water', ''));
  assert.notDeepEqual(old, dated);
  assert.deepEqual(inTodaysLines(old), dated);
  assert.deepEqual(inTodaysLines(dated), dated);
  assert.deepEqual(inTodaysLines(game.observed), game.observed);
};
