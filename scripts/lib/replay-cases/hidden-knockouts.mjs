import assert from 'node:assert/strict';
import { packedSpread } from '../inference/knowledge.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, readOff }) => {
  // Neither item announces itself. One of the possible items has
  // a Damage handler that can save the recipient on a different draw.
  const fixed = (hp, item) => played('gen3ou', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }],
    [{ species: 'Kadabra', gender: 'M', ability: 'Synchronize', level: 40,
      moves: ['Calm Mind'], item, evs: { hp } }],
  ], ['move 1', 'move 1'], [], 1);
  const rolled = (move, natureOfSource, spa) => (hp, item, spd = 0, nature = 'Serious') => played('gen3ou', [
    [{ species: 'Tyranitar', gender: 'M', ability: 'Sand Stream', moves: [move],
      nature: natureOfSource, evs: { spa, spe: 252 } }],
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Agility'], item, evs: { hp, spd }, nature }],
  ], ['move 1', 'move 1'], [], 1);
  // The last hit also has a chance to miss. Its other outcome
  // cannot account for either of the identical knockouts.
  for (const play of [fixed, rolled('Ice Beam', 'Modest', 252), rolled('Blizzard', 'Serious', 4)]) {
    const game = play(4, ''), other = play(8, 'Focus Band'), survives = play(252, '', 252, 'Calm');
    assert(verifiedReplay(game.observed, other.observed).match);
    assert(!survives.observed.some(l => l.endsWith('|0 fnt')));
    const result = await inferSpreads({ ...game, sets: [game.sets[0], readOff(game)[1]], known: [true, false] });
    assert(result.complete && !result.warnings.length);
    const target = result.pokemon.find(p => p.id === 'p2:0');
    assert(result.equipment.get(target.id).items.includes('Focus Band'));
    const possible = ({ sets: [, [set]] }) => target.contains(...packedSpread(set));
    if (play === fixed) {
      // This investment works with a lower IV. The actual packed
      // set omits the default IVs and survives the hit.
      const survives = fixed(68, ''), set = survives.sets[1][0];
      assert.equal(set.ivs, undefined);
      assert(!verifiedReplay(game.observed, survives.observed).match);
      assert(target.contains(set.evs, set.nature));
      assert(!possible(survives));
    }
    assert(possible(game) && possible(other) && !possible(survives));
    assert(result.events.some(e => e.shown === '100/100 → 0'));
  }
};
