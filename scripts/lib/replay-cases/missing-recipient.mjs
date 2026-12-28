import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The missing hit can show up as either an immunity line or just a
  // different list of recipients on the move, naming no item in either.
  const target = { species: 'Whimsicott', ability: 'Infiltrator', item: 'Ring Target', moves: ['Tailwind'], evs: { hp: 252 } };
  const attacker = { species: 'Regidrago', ability: "Dragon's Maw", evs: { spa: 252, hp: 252 } };
  for (const doubles of [true, false]) {
    const game = doubles ? played('gen9doublesou', [
      [{ species: 'Raging Bolt', ability: 'Protosynthesis', moves: ['Protect'] },
        { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }, target],
      [{ species: 'Maushold-Four', ability: 'Technician', moves: ['Population Bomb'] },
        { ...attacker, moves: ['Dragon Energy'] }],
    ], ['team 123', 'team 12'], [['move 1, switch 3', 'move 1 1, move 1']], 0) :
      played('gen9ou', [[target], [{ ...attacker, moves: ['Dragon Pulse'] }]], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    const [ours] = readOff(game);
    for (const set of ours) set.item = '';
    const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 2 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
