import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, searchReplay }) => {
  const play = (nature, ability) => played('gen9doublesou', [
    [{ species: 'Chansey', ability: 'Natural Cure', moves: ['Seismic Toss'] },
      { species: 'Ursaluna', ability: 'Guts', moves: ['Protect'] }],
    [{ species: 'Slowpoke', level: 20, ability, item: 'Wiki Berry', moves: ['Endure'], nature },
      { species: 'Cresselia', ability: 'Levitate', moves: ['Trick Room'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 1, '1,2,3,2');
  const game = play('Brave', 'Oblivious');
  assert(game.observed.includes('|-enditem|p2a: Slowpoke|Wiki Berry|[eat]'));
  const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  for (const abilities of [['Oblivious'], ['Oblivious', 'Own Tempo']]) {
    const result = await inferEVs({ ...game, battleDate: '2026-11-02', known: [true, false] }, replay, {
      fielded: [],
      candidatesFor: (s, i, field) => i === 0 && field === 'ability' ? abilities : [game.sets[s][i][field]],
    });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    const slowpoke = result.pokemon.find(p => p.id === 'p2:0');
    // Own Tempo can hide the entire reaction. Check each nature
    // against actual plays with every ability still available.
    for (const { name } of Dex.natures.all()) {
      const plays = abilities.some(a => verifiedReplay(game.observed, play(name, a).observed).match);
      assert.equal(slowpoke.contains({ hp: 252 }, name, {}), plays, name);
    }
  }
};
