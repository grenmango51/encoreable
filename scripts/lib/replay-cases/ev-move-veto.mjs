import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const items = ['', 'Choice Band', 'Choice Scarf', 'Choice Specs', 'Assault Vest'];
  const read = async (game, abilities = [game.sets[1][0].ability]) => {
    const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const result = await inferEVs({ ...game, known: [true, false] }, replay, {
      fielded: [],
      candidatesFor: (s, i, field) => i ? [game.sets[s][i][field] || '']
        : field === 'item' ? items.slice() : abilities.slice(),
    });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    const [set] = game.sets[1];
    assert(result.pokemon.find(p => p.id === 'p2:0').contains(set.evs, set.nature, set.ivs));
    return result.equipment.get('p2:0').items;
  };
  const wall = { species: 'Toxapex', ability: 'Regenerator', moves: ['Haze'], evs: { hp: 252, def: 252 } };
  const both = [['move 1', 'move 1'], ['move 1', 'move 2']];
  const lead = ['team 1', 'team 1'];
  // The earlier hit need not reproduce under the rebuilt spread and
  // a different item. The two actions alone already disprove all four.
  const attack = played('gen9ou', [[wall], [
    { species: 'Kingambit', ability: 'Defiant', moves: ['Iron Head', 'Swords Dance'], evs: { atk: 252 } },
  ]], lead, both, 1);
  assert.deepEqual(await read(attack), ['']);

  // Suppression is hidden. Each of these alternative sets actually
  // plays both status moves despite the different request handlers.
  const play = (ability, item) => played('gen9ou', [[wall], [
    { species: 'Golurk', ability, item, moves: ['Protect', 'Substitute'] },
  ]], lead, both, 1);
  const inactive = play('Iron Fist', '');
  for (const item of items.slice(1)) assert(verifiedReplay(inactive.observed, play('Klutz', item).observed).match);
  assert.deepEqual(await read(inactive, ['Iron Fist', 'Klutz']), items);

  // The first move itself disappears from its slot. A lock need
  // not persist until the next action even though nobody switched.
  const copy = item => played('gen9nationaldex', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Agility'], evs: { spe: 252 } }],
    [{ species: 'Mr. Mime', ability: 'Soundproof', item, moves: ['Mimic', 'Calm Mind'] }],
  ], lead, both, 1);
  const first = copy('');
  assert(verifiedReplay(first.observed, copy('Choice Band').observed).match);
  assert((await read(first)).includes('Choice Band'));

  // The item was suppressed at the second request. At the third it
  // works again, but another Pokémon inserts an extra action which
  // the user never selected. Its move line has no source tag.
  const again = item => played('gen9doublesou', [
    [wall, { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Golurk', ability: 'Iron Fist', item, moves: ['Shadow Punch', 'Iron Defense'] },
      { species: 'Smeargle', ability: 'Own Tempo', moves: ['Magic Room', 'Instruct'], evs: { spe: 252 } }],
  ], ['team 12', 'team 12'], ['move 1 1, move 1', 'move 2, move 1', 'move 1 1, move 2 -1']
    .map(choice => ['move 1, move 1', choice]), 1);
  const forced = again('');
  assert(verifiedReplay(forced.observed, again('Assault Vest').observed).match);
  assert((await read(forced)).includes('Assault Vest'));
};
