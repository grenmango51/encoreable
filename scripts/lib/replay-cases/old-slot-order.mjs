import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';

export default async ({ played, searchReplay }) => {
  // Neither recipient moved. A prior turn's slot effects heal the
  // replacements on the same turn, after their entry damage.
  const team = spe => [
    { species: 'Clefable', ability: 'Unaware', moves: ['Stealth Rock', 'Wish'] },
    { species: 'Mew', ability: 'Synchronize', moves: ['Psychic'], evs: { hp: 252, spe } },
  ];
  const game = played('gen9ou', [team(120), team(252)], ['team 12', 'team 12'],
    [['move 1', 'move 1'], ['move 2', 'move 2'], ['switch 2', 'switch 2']], 1);
  assert.deepEqual(game.observed.filter(l => l.startsWith('|-heal|')).map(l => l.split('|')[2]), ['p2a: Mew', 'p1a: Mew']);
  const playback = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  for (const [battleDate, slower] of [['2024-01-01', true], ['2026-07-14', false]]) {
    const result = await inferEVs({ ...game, battleDate, known: [true, false] }, playback, {
      fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
    });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    const rec = result.pokemon.find(p => p.id === 'p2:1');
    assert(rec.contains(team(252)[1].evs, 'Serious'));
    assert.equal(rec.contains(team(0)[1].evs, 'Serious'), slower);
  }
};
