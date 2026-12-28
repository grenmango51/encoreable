import assert from 'node:assert/strict';
import { acceptsEVs, inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const play = (iv, userHP, targetHP) => played('gen9nationaldex', [
    [{ species: 'Gengar', gender: 'F', ability: 'Cursed Body', moves: ['Pain Split', 'Night Shade'],
      evs: { hp: userHP, spe: 252 }, ivs: { hp: iv } }],
    [{ species: 'Milotic', gender: 'F', ability: 'Marvel Scale', nature: 'Calm', moves: ['Haze'],
      evs: { hp: targetHP, spd: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  const game = play(31, 0, 176);
  const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  const result = await inferEVs({ ...game, known: [false, false] }, replay, {
    fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
  });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const kept = (s, { sets }) => {
    const set = sets[s][0];
    return acceptsEVs(result.knowledge.get(`p${s + 1}:0`), set.evs, set.nature, set.ivs || {});
  };
  // Different exact HP behind the same public reset can give the same second hit.
  for (const other of [game, play(30, 0, 164), play(31, 12, 184), play(31, 40, 252)]) {
    assert(verifiedReplay(game.observed, other.observed).match);
    assert(kept(0, other) && kept(1, other));
  }
  // The reset alone permits this user. The next hit constrains the
  // recipient's maximum, so the two maxima no longer fit together.
  const weaker = play(23, 0, 116);
  const reset = x => x.observed.filter(l => l.startsWith('|-sethp|'));
  assert.deepEqual(reset(weaker), reset(game));
  assert(!kept(0, weaker));
};
