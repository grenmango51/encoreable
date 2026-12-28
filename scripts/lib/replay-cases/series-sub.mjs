import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const battle = nature => played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Substitute', 'Baton Pass'] },
      { species: 'Heracross', gender: 'F', ability: 'Guts', moves: ['Focus Punch'], nature: 'Careful', evs: { spd: 120 } }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled', 'Ice Beam'], nature,
      evs: { spa: nature === 'Modest' ? 252 : 0, hp: 252 } },
      { species: 'Forretress', gender: 'M', ability: 'Sturdy', nature: 'Bold', ivs: { atk: 0 }, moves: ['Earthquake'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2'], ['switch 2', ''], ['move 1', 'switch 2'], ['move 1', 'move 1']], 0);
  const trial = battle('Modest'), desired = battle('Careful');
  const turns = splitTurns(battleLines(desired.observed));
  const index = turns[4].findIndex(line => line.includes('|Substitute|[damage]'));
  assert(index > 0, turns[4].join('\n'));
  const actual = splitTurns(battleLines(trial.observed))[4][index];
  assert.match(actual, /^\|-end\|.*Substitute/, trial.observed.join('\n'));
  const { built } = await searchReplay({ ...trial, known: [true, true], maxTrials: 1 });
  const slots = trial.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, name, side: 'p' + (s + 1) })));
  const { hits } = await readHits({ built }, slots, turns, 0, { turn: 4, index, expected: turns[4][index], actual });
  const first = hits.find(h => h.turn === 2);
  assert(first.takes[1] < first.top / first.max);
};
