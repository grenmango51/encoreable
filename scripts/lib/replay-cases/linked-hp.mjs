import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  const read = async (game, known) => {
    const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const answer = await inferEVs({ ...game, known }, replay, {
      fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
    });
    assert(answer.complete);
    assert.deepEqual(answer.warnings, []);
    return answer.pokemon;
  };
  // Later hits on Dondozo restrict the attacker's maximum through
  // the earlier drain or recoil, even from the spectator's screen.
  for (const [species, ability, move, count] of [
    ['Breloom', 'Technician', 'Drain Punch', 7],
    ['Staraptor', 'Reckless', 'Brave Bird', 27],
  ]) {
    const play = (own, other) => played('gen9doublesou', [
      [{ species, ability, moves: ['Substitute', move, 'Protect'], item: 'Leftovers', evs: { hp: own } },
        { species: 'Dusclops', ability: 'Pressure', moves: ['Calm Mind', 'Night Shade'] }],
      [{ species: 'Dondozo', ability: 'Unaware', moves: ['Curse'], item: 'Leftovers', evs: { hp: other, def: 4 } },
        { species: 'Slowking', ability: 'Own Tempo', moves: ['Calm Mind'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2 1, move 2 1', 'move 1, move 1'],
      ['move 3, move 2 1', 'move 1, move 1']], 0);
    const game = play(252, 0), pokemon = await read(game, [false, false]);
    assert(pokemon[0].initialStats.hp.count <= count, move);
    for (const sample of [game, ...move === 'Brave Bird' ? [play(192, 0), play(224, 8)] : []]) {
      assert.deepEqual(battleLines(sample.observed), battleLines(game.observed));
      for (const s of [0, 1]) {
        const [set] = sample.sets[s];
        assert(pokemon.find(p => p.id === `p${s + 1}:0`).contains(set.evs, set.nature, set.ivs ?? {}));
      }
    }
  }
  // With the opposing side known, a later hit on a replacement
  // can still narrow the maximum its teammate used for a delayed heal.
  const game = played('gen9ou', [
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Curse'], evs: { def: 4 } },
      { species: 'Sylveon', ability: 'Cute Charm', moves: ['Wish'], evs: { hp: 4 } }],
    [{ species: 'Dusclops', ability: 'Pressure', moves: ['Calm Mind', 'Night Shade'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 2'], ['switch 2', 'move 1'], ['move 1', 'move 1'],
    ['switch 2', 'move 2'], ['move 1', 'move 2'], ['move 1', 'move 2']], 2);
  const pokemon = await read(game, [false, true]);
  assert(pokemon[1].initialStats.hp.count <= 18);
  for (const [i, set] of game.sets[0].entries()) assert(pokemon[i].contains(set.evs, set.nature, set.ivs ?? {}));
};
