import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed Scarf explains why Beads of Ruin announced before
  // Drought. The hit needs another item and the entrance needs other Speeds.
  const game = played('gen9doublesou', [
    [{ species: 'Electrode', ability: 'Static', moves: ['Explosion'] },
      { species: 'Gengar', ability: 'Cursed Body', moves: ['Nasty Plot', 'Protect'] },
      { species: 'Chi-Yu', ability: 'Beads of Ruin', moves: ['Heat Wave'], item: 'Choice Specs', nature: 'Modest', evs: { spa: 252, spe: 100 } }],
    [{ species: 'Chansey', level: 1, ability: 'Natural Cure', moves: ['Soft-Boiled'] },
      { species: 'Mismagius', ability: 'Levitate', moves: ['Nasty Plot', 'Protect'] },
      { species: 'Ninetales', ability: 'Drought', nature: 'Timid', evs: { def: 100 }, moves: ['Nasty Plot'] }],
  ], ['team 123', 'team 123'], [
    ['move 1, move 1', 'move 1, move 1'], ['switch 3, pass', 'switch 3, pass'], ['move 1, move 2', 'move 1, move 2'],
  ], 0, '1,2,3,4');
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][2], { item: 'Choice Scarf', nature: 'Modest' });
  const start = await searchReplay({ ...game, sets, known: [false, true], budgetScale: 0.1 }, null, { opening: 1, pause: true });
  const { built } = start.more ? await start.more(() => true) : start;
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
