import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  const mon = (species, ability, move, item) => ({ species, ability, moves: [move], item });
  const deer = mon('Stantler', 'Intimidate', 'Skill Swap'), ape = mon('Primeape', 'Defiant', 'Protect');
  const slow = mon('Slowpoke', 'Own Tempo', 'Calm Mind');
  const play = teams => played('gen9doublesou', teams, ['team 12', 'team 12'],
    [['move 1 1, move 1', 'move 1, move 1']], 0).observed;

  // In February 2025 the copy already waited for all entrants.
  // Today the cure also waits and still comes first.
  const entry = play([[{ ...deer, item: 'Mirror Herb' }, slow],
    [ape, mon('Slowbro', 'Regenerator', 'Calm Mind', 'White Herb')]]);
  const now = ['|t:|1738713600', ...entry.filter(l => !l.startsWith('|t:|'))];
  const cure = now.indexOf('|-enditem|p2b: Slowbro|White Herb');
  assert(cure > 0 && now[cure + 2].endsWith('|Mirror Herb'));
  assert.deepEqual(inTodaysLines(now), now);
  assert.deepEqual(inTodaysLines(entry), entry);

  // The copy follows both abilities even when their starts trade places.
  const swap = play([[deer, ape], [mon('Dusclops', 'Pressure', 'Calm Mind', 'Mirror Herb'), slow]]);
  const first = swap.indexOf('|-ability|p2a: Dusclops|Intimidate|boost');
  const second = swap.indexOf('|-ability|p1a: Stantler|Pressure');
  assert(first > 0 && second > first && swap[second + 1].endsWith('|Mirror Herb'));
  const old = swap.with(first - 1, swap[first - 1].replace('|Skill Swap|', '|move: Skill Swap|'));
  old.splice(first, 0, ...old.splice(second, 1));
  assert.deepEqual(inTodaysLines(old), swap);
  assert.deepEqual(inTodaysLines(swap), swap);
}
