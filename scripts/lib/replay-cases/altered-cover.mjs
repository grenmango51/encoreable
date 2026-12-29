import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // With the guessed ability the hit bypasses the Substitute. Changing
  // the ability puts the hit on the Substitute but leaves it intact.
  const game = played('gen9ou', [
    [{ species: 'Dragapult', ability: 'Clear Body', moves: ['Protect', 'U-turn'],
      evs: { atk: 252, spe: 252 }, nature: 'Adamant' }],
    [{ species: 'Ogerpon-Wellspring', item: 'Wellspring Mask', ability: 'Water Absorb',
      moves: ['Substitute', 'Swords Dance'], teraType: 'Water', evs: { hp: 88, spe: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1 terastallize'], ['move 2', 'move 2']], 0);
  assert(game.observed.includes('|-end|p2a: Ogerpon|Substitute'));
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], { ability: 'Infiltrator', item: 'Heavy-Duty Boots', nature: 'Timid', evs: { spa: 252, spe: 252 } });
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 14 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
