import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Hidden Power Ice'], nature: 'Timid',
      evs: { hp: 4, spa: 120, spd: 36, spe: 252 }, ivs: { hp: 31, atk: 3, def: 31, spa: 31, spd: 29, spe: 28 } }],
    [{ species: 'Venusaur', ability: 'Overgrow', nature: 'Lax', moves: ['Curse'],
      evs: { hp: 60, atk: 4, def: 192, spd: 32, spe: 4 } }],
  ], ['move 1', 'move 1'], [['move 1', 'move 1']], 0);
  const [user] = readOff(game)[0];
  Object.assign(user, { nature: 'Timid', moves: ['Hidden Power Flying'],
    evs: { hp: 4, atk: 0, def: 0, spa: 124, spd: 32, spe: 252 },
    ivs: { hp: 31, atk: 2, def: 31, spa: 30, spd: 30, spe: 30 } });
  const result = await searchReplay({ ...game, sets: [[user], game.sets[1]], known: [false, true], maxTrials: 12 });
  assert(result.built.report.complete);

  // The first hit can also agree right down to the HP until a
  // different target distinguishes the two attacking stats.
  const switched = played('gen3ou', [
    [{ species: 'Metagross', ability: 'Clear Body', moves: ['Hidden Power Grass', 'Earthquake'],
      nature: 'Adamant', evs: { hp: 168, atk: 252, spe: 88 } }],
    [{ species: 'Starmie', ability: 'Natural Cure', moves: ['Recover'], nature: 'Naughty', evs: { def: 4, spd: 4 } },
      { species: 'Heracross', gender: 'F', ability: 'Guts', moves: ['Swords Dance'], nature: 'Adamant', evs: { hp: 4 } }],
  ], ['move 1', 'move 1'], [['move 1', 'switch 2']], 2, '1,2,3,7');
  const [attacker] = readOff(switched)[0];
  Object.assign(attacker, { nature: 'Adamant', moves: ['Hidden Power Bug', 'Earthquake'],
    evs: { hp: 168, atk: 252, def: 0, spa: 0, spd: 0, spe: 88 },
    ivs: { hp: 31, atk: 30, def: 30, spa: 29, spd: 28, spe: 31 } });
  const options = { ...switched, sets: [[attacker], switched.sets[1]], known: [false, true] };
  const first = await searchReplay({ ...options, maxTrials: 1 });
  assert.equal(first.built.report.diffs[0].turn, 2);
  const fixed = await searchReplay({ ...options, maxTrials: 16 });
  assert(fixed.built.report.complete, JSON.stringify(fixed.built.report.diffs[0]));
};
