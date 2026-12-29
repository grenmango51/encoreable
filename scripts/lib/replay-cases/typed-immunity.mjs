import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs, evSets } from '../inference/evs.mjs';

export default async ({ played }) => {
  for (const [species, ability, type, effect] of [
    ['Vaporeon', 'Water Absorb', 'Water', '-immune'],
    ['Jolteon', 'Volt Absorb', 'Electric', '-heal'],
    ['Houndoom', 'Flash Fire', 'Fire', '-start'],
    ['Shedinja', 'Wonder Guard', 'Water', '-immune'],
  ]) {
    const game = played('gen3ou', [
      [{ species: 'Zapdos', ability: 'Pressure', moves: ['Hidden Power ' + type] }],
      [{ species, ability, moves: ['Substitute'] }],
    ], ['move 1', 'move 1'], [], 2);
    const i = game.observed.findIndex(l => l.includes('|Hidden Power|'));
    const next = game.observed[i + 1];
    assert(next.startsWith('|' + effect + '|') && next.includes('ability: ' + ability), next);
    const result = await inferSpreads({ ...game, known: [false, true] });
    assert(result.complete);
    const kn = result.knowledge.get('p1:0'), set = game.sets[0][0];
    assert(acceptsEVs(kn, set.evs, set.nature, set.ivs));
    // The last callback asks the simulator about the target.
    if (species === 'Shedinja') assert.equal(kn.ivClasses, undefined);
    else {
      assert(!acceptsEVs(kn, set.evs, set.nature, {}));
      assert(evSets(kn) < evSets({ ...kn, ivClasses: undefined }) / 10);
    }
  }
};
