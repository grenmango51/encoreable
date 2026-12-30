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
  // The damage on turn one leaves fewer possible starting HP than
  // the displayed percentage alone for a hit with two unknown stats.
  const twice = (hp, def, atk) => played('gen9doublesou', [
    [{ species: 'Dondozo', nature: 'Bold', ability: 'Unaware', item: 'Covert Cloak', moves: ['Rain Dance'], evs: { hp, def } },
      { species: 'Indeedee', ability: 'Inner Focus', moves: ['Calm Mind'] }],
    [{ species: 'Leafeon', nature: 'Timid', ivs: { atk: 0 }, ability: 'Chlorophyll', item: 'Covert Cloak',
      moves: ['Leaf Blade', 'Protect'], evs: { atk, hp: 1 } },
      { species: 'Dusclops', ability: 'Pressure', moves: ['Calm Mind', 'Night Shade'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 2, move 2 1'], ['move 1, move 1', 'move 1 1, move 1']], 0);
  const hits = twice(252, 252, 0), both = await read(hits, [false, false]);
  assert(both[0].initialStats.def.count <= 48);
  assert(both[2].initialStats.atk.count <= 32);
  for (const other of [hits, twice(244, 248, 4), twice(240, 252, 0)]) {
    assert.deepEqual(battleLines(other.observed), battleLines(hits.observed));
    for (const side of [0, 1]) {
      const [set] = other.sets[side];
      assert(both[2 * side].contains(set.evs, set.nature, set.ivs ?? {}));
    }
  }
  // The earlier drain links the two maxima. The later special hit
  // therefore limits which HP and Special Attack inputs go together
  // on Breloom, even though only Dondozo takes damage.
  const follow = (hp, other) => played('gen9doublesou', [
    [{ level: 60, species: 'Breloom', ability: 'Technician', moves: ['Substitute', 'Drain Punch', 'Energy Ball'],
       item: 'Leftovers', nature: 'Modest', evs: { hp, spa: 252 } },
     { level: 60, species: 'Dusclops', ability: 'Pressure', moves: ['Calm Mind'] }],
    [{ level: 60, species: 'Dondozo', ability: 'Unaware', moves: ['Curse'], item: 'Leftovers',
       nature: 'Naive', ivs: { spd: 0 }, evs: { hp: other } },
     { level: 60, species: 'Slowking', ability: 'Own Tempo', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2 1, move 1', 'move 1, move 1'],
    ['move 3 1, move 1', 'move 1, move 1']], 0);
  const later = follow(124, 120), linked = await read(later, [false, false]);
  assert(!linked[0].contains({ hp: 92, spa: 128 }, 'Modest', {}));
  for (const sample of [later, follow(92, 116), follow(60, 128)]) {
    assert.deepEqual(battleLines(sample.observed), battleLines(later.observed));
    for (const s of [0, 1]) {
      const [set] = sample.sets[s];
      assert(linked[2 * s].contains(set.evs, set.nature, set.ivs ?? {}));
    }
  }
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
