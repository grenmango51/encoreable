import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Chien-Pao', ability: 'Sword of Ruin', nature: 'Jolly', evs: { spe: 252 }, moves: ['Ruination'] },
      { species: 'Dragapult', ability: 'Clear Body', item: 'Shell Bell', nature: 'Adamant', evs: { atk: 252 }, moves: ['Dragon Darts'] }],
    [{ species: 'Cresselia', ability: 'Levitate', item: 'Sitrus Berry', level: 69, moves: ['Calm Mind'] },
      { species: 'Clefairy', ability: 'Magic Guard', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1 -2, move 1 1', 'move 1, move 1']], 0);
  // Both hits pay for the heal, with a berry between them. A larger
  // maximum could print it only from another HP behind the earlier 51%.
  assert(game.observed.some(l => l.includes('|64/100|[from] item: Shell Bell')));
  assert(game.observed.some(l => l.includes('|51/100')));
  game.sets[0][1].evs.hp = 252;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
