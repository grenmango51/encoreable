import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const match = (evs, seed, turns = 2, ivs, gender) => played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', gender, evs: { spa: 252, spe: 252 },
      nature: 'Timid', moves: ['Earthquake', 'Flamethrower'] }],
    [{ species: 'Snorlax', ability: 'Immunity', gender, evs: { spd: 252, ...evs },
      ivs, nature: 'Calm', moves: ['Amnesia'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 1', 'move 1']].slice(0, turns), 1, '1,2,3,' + seed);
  const game = match({ hp: 252 }, 2), other = match({ hp: 248 }, 2);
  assert(verifiedReplay(game.observed, other.observed).match);
  const early = match({ def: 60 }, 19, 1, { hp: 0 });
  assert(verifiedReplay(match({ hp: 252 }, 2, 1).observed, early.observed).match);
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
    const witness = match({ def, spd }, 117, 2, undefined, 'F');
    assert(verifiedReplay(game.observed, witness.observed).match);
    assert(kept(witness.sets[1]));
  }
  const mixed = { def: 12, spd: 128 };
  const without = { ...kn, axes: kn.axes.filter(a => a.branch == null) };
  assert(acceptsEVs(without, mixed, 'Calm', {}));
  assert(!acceptsEVs(kn, mixed, 'Calm', {}));

  // Switching back to physical damage puts a second constraint on
  // the same pair in reverse. Each defence still has a witness.
  const third = match({ hp: 252 }, 2, 3);
  const again = await inferSpreads({ ...third, known: [true, false] });
  assert(again.complete);
  const linked = JSON.parse(JSON.stringify(again.knowledge.get('p2:0')));
  for (const [def, spd, seed] of [[40, 252, 628], [48, 128, 734]]) {
    const witness = match({ def, spd }, seed, 3, undefined, 'F');
    assert(verifiedReplay(third.observed, witness.observed).match);
    const [set] = witness.sets[1];
    assert(acceptsEVs(linked, set.evs, set.nature, set.ivs || {}));
  }
  const combined = { def: 40, spd: 128 };
  assert(acceptsEVs(kn, combined, 'Calm', {}));
  assert(!acceptsEVs(linked, combined, 'Calm', {}));
  // Each pair of consecutive hits works separately. Two roll paths
  // reach the second display, neither continues through the third.
  const interrupted = { def: 36, spd: 208 };
  assert(acceptsEVs(kn, interrupted, 'Calm', {}));
  assert(!acceptsEVs(linked, interrupted, 'Calm', {}));

  // The same exact HP paths have to go through the heals as well.
  const healed = hp => played('gen3ou', [
    [{ species: 'Salamence', ability: 'Intimidate', evs: { spa: 252, spe: 252 },
      nature: 'Timid', moves: ['Earthquake', 'Flamethrower'] }],
    [{ species: 'Snorlax', ability: 'Immunity', item: 'Leftovers', evs: { hp, spd: 252 },
      nature: 'Calm', moves: ['Amnesia'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1'], ['move 1', 'move 1']], 1, '1,2,3,2');
  const recovered = healed(252);
  const reading = await inferSpreads({ ...recovered, known: [true, false] });
  assert(reading.complete);
  const after = reading.knowledge.get('p2:0');
  for (const hp of [252, 248, 244]) {
    const witness = healed(hp);
    assert(verifiedReplay(recovered.observed, witness.observed).match);
    assert(acceptsEVs(after, witness.sets[1][0].evs, 'Calm', {}));
  }
  // Five paths reach the second heal but none reaches the third.
  assert(!acceptsEVs(after, { def: 56, spd: 232 }, 'Calm', {}));
};
