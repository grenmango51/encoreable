import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Moltres', ability: 'Flame Body', moves: ['Agility', 'Protect'], nature: 'Mild', ivs: { def: 16 } },
      { species: 'Ursaluna', ability: 'Guts', moves: ['Swords Dance'], nature: 'Lonely', ivs: { def: 16 } }],
    [{ species: 'Snorlax', ability: 'Gluttony', item: 'Figy Berry', moves: ['Belly Drum', 'Body Slam'],
      evs: { hp: 252, atk: 252 }, nature: 'Modest' },
      { species: 'Cresselia', ability: 'Levitate', moves: ['Helping Hand'] }],
  ], ['team 12', 'team 12'], [
    ['move 1, move 1', 'move 2 2, move 1 -1'], ['move 1, move 1', 'move 2 1, move 1 -1'], ['move 2, move 1', 'move 1, move 1 -1'],
  ], 0, '1,2,3,10');
  assert(game.observed.includes('|-start|p2a: Snorlax|confusion'));
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) {
    const { moves, ability, item } = game.sets[s][i];
    Object.assign(set, { moves, ability, item });
  }
  // With only a few trials per pass, resume at the earlier hit with
  // a nature that still lets the berry confuse its eater on turn three.
  const first = await searchReplay({ ...game, sets, known: [false, false], budgetScale: 0.009 }, null, { pause: true });
  let passes = 0;
  const { built } = first.more ? await first.more(() => ++passes >= 4) : first;
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
