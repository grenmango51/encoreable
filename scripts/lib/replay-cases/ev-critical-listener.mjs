import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = (ability, item, seed) => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Honchkrow', ability, item, moves: ['Drill Peck'], evs: { hp: 4, atk: 4 }, nature: 'Adamant' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, seed);

  // The simulator fixes the observed critical result in the stat
  // probe. A second listener still requires the whole assignment.
  for (const [ability, alone] of [['Insomnia', true], ['Super Luck', false]]) {
    const game = play(ability, 'Scope Lens');
    assert.equal(game.observed.some(l => l.startsWith('|-crit|')), !alone);
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    assert(r.events.some(e => e.damage));
    assert.equal(!!r.census.counts['EV isolated ratio listeners skipped'], alone);
    const attacker = r.pokemon.find(p => p.id === 'p2:0');
    // A type-independent item gated on the other category is
    // also possible, even when the critical result was observed.
    const seed = alone ? undefined : '1,2,3,143';
    for (const other of [game, play(ability, 'Razor Claw'), play(ability, 'Wise Glasses', seed), play(ability, '', seed)]) {
      const [set] = other.sets[1];
      assert(verifiedReplay(game.observed, other.observed).match);
      assert(r.equipment.get(attacker.id).items.includes(set.item || ''));
      assert(attacker.contains(set.evs, set.nature, set.ivs));
    }
  }

  // The earlier physical hits must leave room for the only special
  // hit. Its table rules out an investment neither earlier move reads.
  const series = (item, atk) => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], evs: { hp: 252, def: 252 }, nature: 'Bold' }],
    [{ species: 'Honchkrow', ability: 'Insomnia', item, moves: ['Drill Peck', 'Night Slash', 'Snarl'],
      evs: { hp: 4, atk }, nature: 'Adamant' }],
  ], ['team 1', 'team 1'], [1, 1, 1, 1, 1, 1, 2, 3].map(n => ['move 1', 'move ' + n]), 1);
  const game = series('', 4), other = series('Wide Lens', 0);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  assert(r.events.some(e => e.damage && e.turn === 8));
  const attacker = r.pokemon.find(p => p.id === 'p2:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(r.equipment.get(attacker.id).items.includes(set.item || ''));
    assert(attacker.contains(set.evs, set.nature, set.ivs));
  }
  assert(!attacker.contains({ atk: 4, spa: 252 }, 'Adamant'));
};
