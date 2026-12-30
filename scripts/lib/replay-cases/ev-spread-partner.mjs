import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const rest = [
    { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] },
    { species: 'Umbreon', ability: 'Synchronize', moves: ['Protect'] },
  ];
  const wall = { species: 'Clefable', ability: 'Magic Guard', nature: 'Bold',
    evs: { hp: 252, def: 252 }, moves: ['Rain Dance'] };
  const physical = { species: 'Lucario', ability: 'Inner Focus', nature: 'Adamant',
    evs: { atk: 252, spe: 252 }, moves: ['Rock Slide'] };
  const play = (item, ability, species = 'Chesnaught', defender = wall, user = physical) => played('gen9doublesou', [
    [user, { species: 'Indeedee', ability: 'Inner Focus', moves: ['Protect'] }, ...rest],
    [{ species, ability, item, moves: ['Rain Dance'] }, defender, ...rest],
  ], ['team 1234', 'team 1234'], [['move 1, move 1', 'move 1, move 1']], 0);
  const items = ['', 'Bright Powder', 'Ring Target', 'Safety Goggles'];
  const game = play('', 'Overgrow');
  // Each assignment can pass all the hit checks. The partner's
  // equipment is still open, but the second hit limits Clefable.
  for (const item of items) assert(verifiedReplay(game.observed, play(item, 'Bulletproof').observed).match);
  const read = async (input, abilities) => {
    const playback = await searchReplay({ ...input, known: [true, true], maxTrials: 1 });
    const result = await inferEVs({ ...input, known: [true, false] }, playback, {
      fielded: [],
      candidatesFor: (s, i, field) => !s || i ? [input.sets[s][i][field] || ''] :
        field === 'item' ? items.slice() : abilities.slice(),
    });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    return result;
  };
  const result = await read(game, ['Overgrow', 'Bulletproof']);
  const first = result.equipment.get('p2:0');
  assert.deepEqual(first.items, items);
  assert(first.abilities.includes('Bulletproof'));
  const second = result.pokemon.find(p => p.id === 'p2:1');
  assert(second.contains(wall.evs, wall.nature));
  assert(!second.contains({ atk: 4 }, 'Mild', { def: 0 }));

  // The user's own partner is also targeted. Its Protect callback
  // runs in the same TryHit list as the two defenders' checks.
  const special = { species: 'Jolteon', ability: 'Volt Absorb', nature: 'Modest',
    evs: { spa: 252, spe: 252 }, moves: ['Discharge'] };
  const calm = { ...wall, nature: 'Calm', evs: { hp: 252, spd: 252 } };
  const shield = play('', 'Overgrow', 'Chesnaught', calm, special);
  const hits = await read(shield, ['Overgrow', 'Bulletproof']);
  const protectedAlly = hits.pokemon.find(p => p.id === 'p2:1');
  assert(protectedAlly.contains(calm.evs, calm.nature));
  assert(!protectedAlly.contains({ atk: 4 }, 'Rash', { spd: 0 }));

  // Another ability of the first target can change the second
  // target's damage even though it passed the same hit checks.
  const unguarded = play('', 'Technician', 'Maushold');
  const low = { hp: 252 };
  const guarded = play('', 'Friend Guard', 'Maushold', { ...wall, evs: low });
  assert(verifiedReplay(unguarded.observed, guarded.observed).match);
  const either = await read(unguarded, ['Technician', 'Friend Guard']);
  assert(either.equipment.get('p2:0').abilities.includes('Friend Guard'));
  const partner = either.pokemon.find(p => p.id === 'p2:1');
  assert(partner.contains(low, wall.nature));
  assert(partner.contains(wall.evs, wall.nature));
};
