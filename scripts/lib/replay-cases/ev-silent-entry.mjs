import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const match = (hazard, species, ability, item, hp = 252) => played('gen9ou', [
    [{ species: 'Skarmory', ability: 'Sturdy', moves: [hazard, 'Protect'] }],
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Haze'] },
      { species, item, ability, moves: ['Protect'], evs: { hp, atk: 4 } }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2']], 0);
  const items = ['', 'Focus Band', 'Focus Sash', 'Iron Ball', 'Heavy-Duty Boots'];
  const read = async (game, abilities, pool = items) => {
    const replay = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const result = await inferEVs({ ...game, known: [true, false] }, replay, {
      fielded: [],
      candidatesFor: (s, i, field) => !s || !i ? [game.sets[s][i][field] || ''] :
        field === 'item' ? pool.slice() : abilities.slice(),
    });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    return result.equipment.get('p2:1');
  };
  // A positive loss need not disprove the item on its own. The
  // simulator can suppress it, even with no visible announcement.
  const ignored = match('Stealth Rock', 'Golurk', 'Klutz', 'Heavy-Duty Boots');
  const empty = match('Stealth Rock', 'Golurk', 'Iron Fist', '');
  assert(verifiedReplay(ignored.observed, empty.observed).match);
  const options = ['Iron Fist', 'Klutz'];
  const possible = await read(ignored, options);
  assert(possible.items.includes('Heavy-Duty Boots') && possible.items.includes(''));
  assert.deepEqual(possible.abilities, options);
  assert.deepEqual((await read(ignored, options, ['Heavy-Duty Boots'])).abilities, ['Klutz']);

  for (const hazard of ['Stealth Rock', 'Spikes']) {
    const boots = match(hazard, 'Weavile', 'Pressure', 'Heavy-Duty Boots');
    const other = match(hazard, 'Weavile', 'Pressure', 'Focus Band', 0);
    assert(!verifiedReplay(boots.observed, other.observed).match);
    assert.deepEqual((await read(boots, ['Pressure'])).items, ['Heavy-Duty Boots']);
    const hit = await read(other, ['Pressure']);
    assert(hit.items.includes('Focus Band'));
    assert(!hit.items.includes('Heavy-Duty Boots'));

    // On the same public entrance, either an item or an ability can
    // prevent the loss. Neither is required unless the other is known.
    const wall = match(hazard, 'Clefable', 'Unaware', 'Heavy-Duty Boots');
    const free = match(hazard, 'Clefable', 'Magic Guard', '', 0);
    assert(verifiedReplay(wall.observed, free.observed).match);
    const abilities = ['Unaware', 'Magic Guard'];
    const either = await read(wall, abilities);
    assert(either.items.includes('') && either.items.includes('Heavy-Duty Boots'));
    assert.deepEqual(either.abilities, abilities);
    assert.deepEqual((await read(free, abilities, [''])).abilities, ['Magic Guard']);
  }
};
