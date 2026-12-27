import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';

export default async ({ played, searchReplay }) => {
  // Either investment can accompany a Speed announcement. Together
  // they make Showdown announce Attack instead.
  const play = (atk, spe) => played('gen9ou', [
    [{ species: 'Iron Valiant', ability: 'Quark Drive', item: 'Booster Energy',
      moves: ['Protect'], nature: 'Timid', evs: { hp: 4, atk, spe } }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const game = play(252, 252);
  const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  const result = await inferEVs({ ...game, battleDate: '2026-03-01', known: [false, false] }, replay, {
    fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
  });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const rec = result.pokemon.find(p => p.id === 'p1:0');
  for (const [atk, spe] of [[252, 252], [0, 0], [252, 0]]) {
    const other = play(atk, spe);
    const set = other.sets[0][0];
    const speed = other.observed.some(l => l.endsWith('|quarkdrivespe'));
    assert.equal(speed, atk === spe);
    assert.equal(rec.contains(set.evs, set.nature, {}), speed, atk + '/' + spe);
  }
};
