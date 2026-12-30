import assert from 'node:assert/strict';

// A hit can agree under many maxima. Two changes later in the turn
// distinguish them, even when one uses another Pokémon's exact HP.
export default async ({ played, searchReplay }) => {
  const games = [
    played('gen3ou', [
      [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Curse', 'Wish'], item: 'Leftovers', evs: { hp: 20, spd: 252 } }],
      [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Ice Beam', 'Dragon Dance'] }],
    ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 1', 'move 2']], 0, '1,2,3,303'),
    played('gen9doublesou', [
      [{ species: 'Hatterene', ability: 'Magic Bounce', moves: ['Calm Mind', 'Life Dew'] },
        { species: 'Sinistcha', ability: 'Heatproof', moves: ['Calm Mind'], evs: { hp: 188, def: 4 } }],
      [{ species: 'Arcanine', ability: 'Flash Fire', moves: ['Agility', 'Flare Blitz'] },
        { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2 2, move 1']], 0, '1,2,3,301'),
  ];
  for (const game of games) {
    for (const set of game.sets.flat()) set.level = 100;
    game.sets[0].at(-1).evs.hp = 252;
    const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 8 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
