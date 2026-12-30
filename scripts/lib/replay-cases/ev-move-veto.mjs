import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const items = ['', 'Choice Band', 'Choice Scarf', 'Choice Specs', 'Assault Vest'];
  const read = async (game, abilities = [game.sets[1][0].ability], pool = items) => {
    const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const result = await inferEVs({ ...game, known: [true, false] }, replay, {
      fielded: [],
      candidatesFor: (s, i, field) => i ? [game.sets[s][i][field] || '']
        : field === 'item' ? pool.slice() : abilities.slice(),
    });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    const [set] = game.sets[1];
    const mon = result.pokemon.find(p => p.id === 'p2:0');
    assert(mon.contains(set.evs, set.nature, set.ivs));
    return { mon, items: result.equipment.get('p2:0').items };
  };
  const wall = { species: 'Toxapex', ability: 'Regenerator', moves: ['Haze'], evs: { hp: 252, def: 252 } };
  const both = [['move 1', 'move 1'], ['move 1', 'move 2']];
  const lead = ['team 1', 'team 1'];
  // The earlier hit need not reproduce under the rebuilt spread and
  // a different item. The two actions alone already disprove all four.
  const attack = played('gen9ou', [[wall], [
    { species: 'Kingambit', ability: 'Defiant', moves: ['Iron Head', 'Swords Dance'], evs: { atk: 252 } },
  ]], lead, both, 1);
  const attacker = await read(attack);
  assert.deepEqual(attacker.items, ['']);
  // This hit needs Choice Band at the bottom of the Attack range.
  // A different item for the second move cannot rescue that spread.
  assert(!attacker.mon.contains({ hp: 4, atk: 0 }, 'Modest', { atk: 0 }));

  // A defence and a maximum can each fit the hit without the vest,
  // but fit together only under it. Change the later action and an
  // actual replay with that same pair and the vest becomes possible.
  const defend = (choice, item = '', hp = 252, spd = 180, seed) => played('gen9nationaldex', [
    [{ species: 'Xatu', ability: 'Synchronize', moves: ['Air Slash'], evs: { spa: 4, spe: 252 } }],
    [{ species: 'Garganacl', ability: 'Purifying Salt', moves: ['Stealth Rock', 'Earthquake'],
      item, evs: { hp, spd, def: 4 } }],
  ], lead, [['move 1', choice]], 1, seed);
  const options = game => read(game, ['Purifying Salt', 'Clear Body', 'Sturdy'], ['', 'Assault Vest', 'Focus Band']);
  const field = defend('move 1');
  const denied = await options(field);
  assert(verifiedReplay(field.observed, defend('move 1', 'Focus Band', 252, 168).observed).match);
  assert(denied.mon.contains({ hp: 252, spd: 168, def: 4 }, 'Serious', { spd: 31 }));
  assert(!denied.mon.contains({ hp: 0, spd: 168, def: 4 }, 'Serious', { spd: 31 }));
  const hit = defend('move 2');
  const vest = defend('move 2', 'Assault Vest', 0, 168, '1,14276,3,36636');
  assert(verifiedReplay(hit.observed, vest.observed).match);
  const possible = await options(hit);
  assert(possible.items.includes('Assault Vest'));
  assert(possible.mon.contains({ hp: 0, spd: 168, def: 4 }, 'Serious', { spd: 31 }));

  // The earlier generation installs the condition after executing
  // the move and only checks it at the request.
  const earlier = played('gen3ou', [
    [{ species: 'Skarmory', ability: 'Sturdy', moves: ['Spikes'] }],
    [{ species: 'Claydol', ability: 'Levitate', moves: ['Shadow Ball', 'Reflect'] }],
  ], both[0], both.slice(1), 1);
  assert.deepEqual((await read(earlier, undefined, items.slice(0, 2))).items, ['']);

  // Suppression is hidden. Each of these alternative sets actually
  // plays both status moves despite the different request handlers.
  const play = (ability, item) => played('gen9ou', [[wall], [
    { species: 'Golurk', ability, item, moves: ['Protect', 'Substitute'] },
  ]], lead, both, 1);
  const inactive = play('Iron Fist', '');
  for (const item of items.slice(1)) assert(verifiedReplay(inactive.observed, play('Klutz', item).observed).match);
  assert.deepEqual((await read(inactive, ['Iron Fist', 'Klutz'])).items, items);

  // The first move itself disappears from its slot. A lock need
  // not persist until the next action even though nobody switched.
  const copy = item => played('gen9nationaldex', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Agility'], evs: { spe: 252 } }],
    [{ species: 'Mr. Mime', ability: 'Soundproof', item, moves: ['Mimic', 'Calm Mind'] }],
  ], lead, both, 1);
  const first = copy('');
  assert(verifiedReplay(first.observed, copy('Choice Band').observed).match);
  assert((await read(first)).items.includes('Choice Band'));

  // The item was suppressed at the second request. At the third it
  // works again, but another Pokémon inserts an extra action which
  // the user never selected. Its move line has no source tag.
  const again = (item, flinch) => played('gen9doublesou', [
    [wall, { species: 'Scizor', ability: 'Technician', moves: ['Swords Dance', 'Iron Head'] }],
    [{ species: 'Golurk', ability: 'Iron Fist', item, moves: ['Shadow Punch', 'Iron Defense'] },
      { species: 'Smeargle', ability: 'Own Tempo', moves: ['Magic Room', 'Instruct'], evs: { spe: 252 } }],
  ], ['team 12', 'team 12'], ['move 1 1, move 1', 'move 2, move 1', 'move 1 1, move 2 -1']
    .map((choice, i) => [flinch && i === 2 ? 'move 1, move 2 1' : 'move 1, move 1', choice]), 1, '1,2,3,2');
  // If the original action flinches, the inserted move is the only
  // one this Pokémon shows on the turn.
  for (const flinch of [true, false]) {
    const forced = again('', flinch);
    assert.equal(forced.observed.some(l => l.startsWith('|cant|p2a: Golurk|flinch')), flinch);
    assert(verifiedReplay(forced.observed, again('Assault Vest', flinch).observed).match);
    assert((await read(forced)).items.includes('Assault Vest'));
  }
};
