import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, readOff }) => {
  const play = (ability, item) => played('gen9ou', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Calm Mind'], evs: { hp: 4, spe: 4 } }],
    [{ species: 'Golurk', ability, item, moves: ['Protect'], evs: { hp: 4, spe: 244 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,2');
  const game = play('Iron Fist', ''), other = play('Klutz', 'Assault Vest');
  assert(verifiedReplay(game.observed, other.observed).match);
  const sets = readOff(game);
  sets[1][0].ability = 'Iron Fist';
  const r = await inferSpreads({ ...game, sets, known: [false, false] });
  assert(r.complete && !r.warnings.length);
  for (const { sets } of [game, other]) {
    for (const [s, [set]] of sets.entries()) {
      const target = r.pokemon.find(p => p.id === `p${s + 1}:0`);
      const { abilities, items } = r.equipment.get(target.id);
      assert(abilities.includes(set.ability) && items.includes(set.item || ''));
      assert(target.contains(set.evs, set.nature, set.ivs || {}));
    }
  }
  // The same item ruled out on Jolteon must survive on Golurk
  // even though the ability used in its rebuild did not work.
  assert(!r.equipment.get('p1:0').items.includes('Assault Vest'));
  // Probing the other abilities on items already kept costs another
  // 21k simulator events here. Count just the kept probes.
  const spent = r.census.counts['closed 2A value runs, kept events'];
  assert(spent < 38000, String(spent));
};
