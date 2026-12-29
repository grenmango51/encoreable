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
    // The last callback asks about effectiveness. Only the IVs
    // whose type would bypass this ability are excluded.
    if (species === 'Shedinja') assert.equal(kn.ivClasses.length, 47);
    else {
      assert(!acceptsEVs(kn, set.evs, set.nature, {}));
      assert(evSets(kn) < evSets({ ...kn, ivClasses: undefined }) / 10);
    }
  }

  // Both attacks are resisted by type. The second can actually
  // connect only if another ability was possible on this turn.
  for (const [species, ability, type, other, swap, keep] of [
    ['Jolteon', 'Volt Absorb', 'Steel', 'Electric', false, false],
    ['Vaporeon', 'Water Absorb', 'Fire', 'Water', false, false],
    ['Vaporeon', 'Water Absorb', 'Water', 'Water', true, true],
    ['Lapras', 'Shell Armor', 'Ice', 'Water', false, true],
    // This callback also reads status. Leave that input open.
    ['Houndoom', 'Flash Fire', 'Ice', 'Fire', false, true],
  ]) {
    const match = t => played('gen3ou', [
      [{ species: 'Alakazam', ability: 'Synchronize', moves: [swap ? 'Skill Swap' : 'Calm Mind', 'Hidden Power ' + t] }],
      [{ species, ability, moves: ['Rest'] }],
    ], [swap ? 'move 1' : 'move 2', 'move 1'], swap ? [['move 2', 'move 1']] : [], 2);
    const game = match(type);
    assert(game.observed.includes('|-resisted|p2a: ' + species));
    const result = await inferSpreads({ ...game, known: [false, true] });
    assert(result.complete);
    const kn = result.knowledge.get('p1:0'), real = game.sets[0][0], alt = match(other).sets[0][0];
    assert(acceptsEVs(kn, real.evs, real.nature, real.ivs));
    assert.equal(acceptsEVs(kn, alt.evs, alt.nature, alt.ivs), keep, species);
  }
};
