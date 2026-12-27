import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const match = (evs, seed, first = false, ivs, gender) => played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', gender, evs: { spa: 252, spe: 252 },
      nature: 'Timid', moves: ['Earthquake', 'Flamethrower'] }],
    [{ species: 'Snorlax', ability: 'Immunity', gender, evs: { spd: 252, ...evs },
      ivs, nature: 'Calm', moves: ['Amnesia'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']].slice(0, first ? 1 : 2), 1, '1,2,3,' + seed);
  const game = match({ hp: 252 }, 2), other = match({ hp: 248 }, 2);
  assert(verifiedReplay(game.observed, other.observed).match);
  const early = match({ def: 60 }, 19, true, { hp: 0 });
  assert(verifiedReplay(match({ hp: 252 }, 2, true).observed, early.observed).match);
  const result = await inferSpreads({ ...game, known: [true, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const kn = JSON.parse(JSON.stringify(result.knowledge.get('p2:0')));
  const kept = ([set]) => acceptsEVs(kn, set.evs, set.nature, set.ivs || {});
  assert(kept(game.sets[1]));
  assert(kept(other.sets[1]));
  // The earlier Defence reaches the right display, but none of its
  // exact endpoints can lead to the next display under Special Defence.
  assert(!kept(early.sets[1]));

  // At the same maximum, both defences have replay witnesses. The
  // exact HP between hits rules out mixing values from different ones.
  for (const [def, spd] of [[24, 128], [12, 252]]) {
    const witness = match({ def, spd }, 117, false, undefined, 'F');
    assert(verifiedReplay(game.observed, witness.observed).match);
    assert(kept(witness.sets[1]));
  }
  const mixed = { def: 12, spd: 128 };
  const without = { ...kn, axes: kn.axes.filter(a => a.branch == null) };
  assert(acceptsEVs(without, mixed, 'Calm', {}));
  assert(!acceptsEVs(kn, mixed, 'Calm', {}));
};
