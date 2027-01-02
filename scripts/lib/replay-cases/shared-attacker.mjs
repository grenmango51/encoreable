import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The earlier attack and four gains from two different donors
  // must fit at once. The itemless attack falls short at the high end.
  const play = item => played('gen9nationaldex', [
    [{ species: 'Alakazam', ability: 'Synchronize', moves: ['Focus Blast'], item, nature: 'Timid', evs: { spa: 252 } },
      { species: 'Landorus-Therian', ability: 'Intimidate', moves: ['Stealth Rock'], evs: { hp: 252 } },
      { species: 'Scizor', ability: 'Technician', moves: ['Swords Dance'], evs: { hp: 248 } }],
    [{ species: 'Ferrothorn', ability: 'Iron Barbs', moves: ['Leech Seed', 'Protect', 'Iron Defense'],
      evs: { hp: 248, spd: 196 }, nature: 'Careful' }],
  ], ['team 123', 'team 1'], [
    ['move 1', 'move 3'], ['switch 2', 'move 1'], ['move 1', 'move 2'], ['switch 3', 'move 1'],
    ['move 1', 'move 2'],
  ], 0);
  const game = play('Choice Specs'), boxes = readOff(game);
  Object.assign(game.sets[0][0], { item: '', boxes: boxes[0][0].boxes });
  for (const set of game.sets.flat()) Object.assign(set, { nature: undefined, evs: undefined });
  const { built } = await searchReplay({ ...game, known: [false, false] });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
