import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';

export default async ({ played }) => {
  const match = (hp, def, spd) => played('gen3ou', [
    [{ species: 'Swampert', ability: 'Torrent', moves: ['Earthquake', 'Ice Beam'] }],
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Swords Dance'], evs: { hp, def, spd } }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 0);
  const game = match(160, 160, 160);
  const result = await inferSpreads({ ...game, known: [true, false] });
  assert(result.complete);
  const kn = JSON.parse(JSON.stringify(result.knowledge.get('p2:0')));
  assert.deepEqual(result.warnings, []);
  // Each attack alone permits a low maximum with the *other*
  // defence low. At that maximum neither defence can be low here.
  const fits = g => {
    const set = g.sets[1][0];
    return acceptsEVs(kn, set.evs, set.nature, set.ivs ?? {});
  };
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  for (const other of [game, match(172, 144, 148), match(144, 176, 172)]) {
    assert.deepEqual(visible(other), visible(game));
    assert(fits(other));
  }
  assert(!fits(match(80, 48, 160)));
  assert(!fits(match(80, 160, 48)));
};
