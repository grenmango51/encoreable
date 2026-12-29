import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex@@@+pokemon:roaringmoon', [
    [{ species: 'Roaring Moon', ability: 'Protosynthesis', item: 'Choice Band', nature: 'Jolly',
      evs: { hp: 32, atk: 40, spe: 252 }, moves: ['Dragon Claw'] }],
    [{ species: 'Toxapex', ability: 'Regenerator', evs: { hp: 252, def: 252 }, nature: 'Bold', moves: ['Recover'] },
      { species: 'Torkoal', level: 5, ability: 'Drought', moves: ['Protect'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2']], 0);
  assert(game.observed.includes('|-start|p1a: Roaring Moon|protosynthesisspe'));
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], { item: '', nature: '', moves: ['Dragon Claw'] });
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
