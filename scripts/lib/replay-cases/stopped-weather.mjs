import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A guessed ordinary choice matches the actions by activating the
  // holder’s item, but then the sand damage appears in reverse order.
  const game = played('gen3ou@@@+item:quickclaw', [
    [{ gender: 'M', species: 'Tyranitar', ability: 'Sand Stream', moves: ['Crunch'] },
      { gender: 'F', species: 'Smeargle', ability: 'Own Tempo', level: 5, evs: { spe: 252 }, ivs: { hp: 0 }, moves: ['Spore', 'Substitute', 'Endeavor'], item: 'Quick Claw' }],
    [{ species: 'Suicune', ability: 'Pressure', item: 'Leftovers', moves: ['Calm Mind', 'Mirror Coat', 'Hydro Pump', 'Ice Beam'] }],
  ], ['switch 2', 'move 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 3', 'move 2']], 0, '1,2,3,14');
  const end = game.observed.slice(game.observed.indexOf('|turn|3'));
  assert(end.includes('|cant|p2a: Suicune|slp') && end.find(l => l.endsWith('[from] Sandstorm'))?.includes('Suicune'));
  const sets = readOff(game);
  sets[0].forEach((set, i) => Object.assign(set, game.sets[0][i]));
  Object.assign(sets[1][0], game.sets[1][0], { moves: ['Calm Mind', 'Hydro Pump', 'Ice Beam'] });
  sets[1][0].boxes.standIns = [];
  sets[0][1].ivs = { hp: 31 };
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false] });
  assert(work.rebuilds < 20, String(work.rebuilds));
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
