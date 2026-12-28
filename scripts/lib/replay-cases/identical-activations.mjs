import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  // The last two activations are identical but only the first of
  // them lowers Attack. Swapping the entire blocks reverses the drops.
  const game = played('gen9doublesou', [
    [{ species: 'Stantler', ability: 'Intimidate', moves: ['Skill Swap'] },
     { species: 'Hitmontop', ability: 'Intimidate', moves: ['Agility'] },
     { species: 'Arcanine', ability: 'Intimidate', moves: ['Agility'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
     { species: 'Slowking', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 123', 'team 12'], [['move 1 -2, move 1', 'move 1, move 1'], ['move 1 -2, switch 3', 'move 1, move 1']], 0);
  const today = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1739630000' : l);
  const old = today.slice();
  for (const [i, line] of old.entries()) {
    if (!line.startsWith('|-activate|p1a: Stantler|Skill Swap|')) continue;
    old[i] = line.replace('|Skill Swap|', '|move: Skill Swap|');
    [old[i + 2], old[i + 5]] = [old[i + 5], old[i + 2]];
  }
  assert(today.includes('|-unboost|p2a: Slowbro|atk|0'));
  assert.deepEqual(inTodaysLines(today), today);
  assert.deepEqual(inTodaysLines(old), today);
};
