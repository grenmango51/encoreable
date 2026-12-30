import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The berry needs a nature that lowers Special Defence. When
  // refitting the hit Snorlax took, keep the damage it dealt too.
  const game = played('gen9doublesou', [
    [{ species: 'Moltres', ability: 'Flame Body', moves: ['Flamethrower', 'Protect'], evs: { spa: 252 }, nature: 'Modest' },
      { species: 'Ursaluna', ability: 'Guts', moves: ['Swords Dance'] }],
    [{ species: 'Snorlax', ability: 'Gluttony', item: 'Aguav Berry', moves: ['Belly Drum', 'Body Slam'],
      evs: { hp: 252, atk: 204, spd: 52 }, nature: 'Naughty' },
      { species: 'Cresselia', ability: 'Levitate', moves: ['Helping Hand'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 2 2, move 1 -1'], ['move 2, move 1', 'move 1, move 1 -1']], 0, '1,2,3,2');
  assert(game.observed.includes('|-start|p2a: Snorlax|confusion'));
  const [, foes] = readOff(game);
  Object.assign(foes[0], { ability: 'Gluttony', moves: ['Belly Drum', 'Body Slam'] });
  foes[1] = game.sets[1][1];
  const { built } = await searchReplay({ ...game, battleDate: '2025-03-01',
    sets: [game.sets[0], foes], known: [true, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
