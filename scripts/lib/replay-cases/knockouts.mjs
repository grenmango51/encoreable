import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, readOff }) => {
  // Both of these maxima permit the same knockout, including the public
  // weather loss and recovery before it. The bulkiest set survives.
  const play = (hp, def = 0, nature = 'Serious', channel = 1) => played('gen3ou', [
    [{ species: 'Tyranitar', gender: 'M', ability: 'Sand Stream', item: 'Leftovers', moves: ['Substitute', 'Rock Slide'],
      nature: 'Adamant', evs: { atk: 252, spe: 252 } }],
    [{ species: 'Zapdos', ability: 'Pressure', item: 'Leftovers', moves: ['Agility'], evs: { hp, def }, nature }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], channel);
  const game = play(4), other = play(8), bulky = play(252, 252, 'Bold');
  assert(game.observed.includes('|-damage|p2a: Zapdos|0 fnt'));
  assert(verifiedReplay(game.observed, other.observed).match);
  assert(!bulky.observed.includes('|-damage|p2a: Zapdos|0 fnt'));
  const result = await inferSpreads({ ...game, sets: [game.sets[0], readOff(game)[1]], known: [true, false] });
  assert(result.complete && !result.warnings.length);
  const target = result.pokemon.find(p => p.id === 'p2:0');
  const accepts = ({ sets: [, [set]] }) => target.contains(set.evs, set.nature, set.ivs);
  assert(accepts(game) && accepts(other));
  assert(!accepts(bulky));
  assert(result.events.some(e => e.damage && e.shown.endsWith('→ 0')));

  // Both of these sets show 7% after the hit. With the same IVs
  // only one can then lose its last HP to the weather.
  const storm = play(100), survives = play(104);
  for (const battle of [storm, survives]) assert(battle.observed.includes('|-damage|p2a: Zapdos|7/100'));
  const knockout = '|-damage|p2a: Zapdos|0 fnt|[from] Sandstorm';
  assert(storm.observed.includes(knockout) && !survives.observed.includes(knockout));
  const weather = await inferSpreads({ ...storm, sets: [storm.sets[0], readOff(storm)[1]], known: [true, false] });
  assert(weather.complete && !weather.warnings.length);
  const zapdos = weather.pokemon.find(p => p.id === 'p2:0');
  const possible = ({ sets: [, [set]] }) => zapdos.contains(set.evs, set.nature, { hp: 31, def: 31 });
  assert(possible(storm) && !possible(survives));
  assert(zapdos.contains(survives.sets[1][0].evs, 'Serious'));

  // With both sides hidden the same line must allow every combination
  // of attack and defence for which some roll can finish the job.
  const publicGame = play(4, 0, 'Serious', 0);
  const both = await inferSpreads({ ...publicGame, sets: readOff(publicGame), known: [false, false] });
  assert(both.complete && !both.warnings.length);
  assert(both.events.some(e => e.damage && e.shown.endsWith('→ 0')));
  for (const [i, [set]] of publicGame.sets.entries()) {
    assert(both.pokemon.find(p => p.id === `p${i + 1}:0`).contains(set.evs, set.nature, set.ivs));
  }
};
