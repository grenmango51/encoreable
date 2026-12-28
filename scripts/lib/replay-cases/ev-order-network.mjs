import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';

export default async ({ played, readOff }) => {
  const quiet = { nature: 'Quiet', ivs: { spe: 0 }, evs: { hp: 4 } };
  const quick = { nature: 'Timid', evs: { spe: 252 } };
  const chain = (item, first, second, third) => played('gen9ou', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', item: 'Air Balloon', moves: ['Calm Mind', 'Wish'], ...first },
      { species: 'Latios', ability: 'Levitate', moves: ['Calm Mind'], ...third }],
    [{ species: 'Espeon', ability: 'Magic Bounce', moves: ['Calm Mind'], ...second },
      { species: 'Electrode', ability: 'Soundproof', item, moves: ['Charge'], ...quiet }],
  ], ['team 12', 'team 12'], [
    ['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'move 1'],
    ['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1'],
  ], 0);
  const read = async game => {
    const sets = readOff(game);
    sets[1][0].ability = 'Magic Bounce';
    sets[1][1].ability = 'Soundproof';
    const result = await inferSpreads({ ...game, sets, known: [false, false] });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    for (const [s, team] of game.sets.entries()) for (const [i, set] of team.entries()) {
      const id = `p${s + 1}:${i}`;
      assert(acceptsEVs(result.knowledge.get(id), set.evs, set.nature, set.ivs || {}));
      assert(result.equipment.get(id).items.includes(set.item || ''));
    }
    return result;
  };

  // Each middle actor has an unannounced item. The last order
  // restricts Latios, then Espeon, then the already benched lead.
  const tight = chain('Air Balloon', quick, quick, { evs: { spe: 252 } });
  const result = await read(tight);
  assert(!acceptsEVs(result.knowledge.get('p1:0'), quiet.evs, quiet.nature, quiet.ivs));

  // If the last item is hidden, the same moves in the same order
  // really can be played with the slow lead.
  const loose = chain('Lagging Tail', quiet, { ...quiet, evs: { spe: 8 } }, quiet);
  const moves = game => game.observed.filter(l => l.startsWith('|move|'));
  assert.deepEqual(moves(loose), moves(tight));
  await read(loose);
};
