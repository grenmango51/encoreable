import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const earlier = played('gen9doublesou', [
    [{ species: 'Moltres', ability: 'Flame Body', moves: ['Agility', 'Protect'], nature: 'Mild', ivs: { def: 16 } },
      { species: 'Ursaluna', ability: 'Guts', moves: ['Swords Dance'], nature: 'Lonely', ivs: { def: 16 } }],
    [{ species: 'Snorlax', ability: 'Gluttony', item: 'Figy Berry', moves: ['Belly Drum', 'Body Slam'],
      evs: { hp: 252, atk: 252 }, nature: 'Modest' },
      { species: 'Cresselia', ability: 'Levitate', moves: ['Helping Hand'] }],
  ], ['team 12', 'team 12'], [
    ['move 1, move 1', 'move 2 2, move 1 -1'], ['move 1, move 1', 'move 2 1, move 1 -1'], ['move 2, move 1', 'move 1, move 1 -1'],
  ], 0, '1,2,3,10');
  const together = played('gen9doublesou', [
    [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Calm Mind'], nature: 'Mild', ivs: { def: 16 } },
      { species: 'Ting-Lu', ability: 'Vessel of Ruin', item: 'Lagging Tail', moves: ['Ruination'], nature: 'Lonely', ivs: { def: 16 } }],
    [{ species: 'Snorlax', ability: 'Gluttony', item: 'Figy Berry', moves: ['Earthquake'], evs: { hp: 252, atk: 252 }, nature: 'Modest' },
      { species: 'Cresselia', ability: 'Levitate', moves: ['Helping Hand'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1 1', 'move 1, move 1 -1']], 0, '1,2,3,4');
  // With only a few trials per pass, resume at the earlier hit with
  // a nature that still lets the berry confuse its eater. The two
  // hits can come on separate turns or from the very same attack.
  for (const [game, budgetScale] of [[earlier, 0.009], [together, 0.011]]) {
    assert(game.observed.includes('|-start|p2a: Snorlax|confusion'));
    const sets = readOff(game);
    for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) {
      const { moves, ability, item } = game.sets[s][i];
      Object.assign(set, { moves, ability, item });
    }
    const first = await searchReplay({ ...game, sets, known: [false, false], budgetScale }, null, { pause: true });
    let passes = 0;
    const { built } = first.more ? await first.more(() => ++passes >= 4) : first;
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
