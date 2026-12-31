import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Both knockouts contribute to one heal. The earlier hit on
  // the recipient must still leave the same displayed HP.
  const game = played('gen9doublesou', [
    [{ species: 'Ting-Lu', ability: 'Vessel of Ruin', nature: 'Jolly', evs: { spe: 252 }, moves: ['Ruination'] },
      { species: 'Primarina', ability: 'Torrent', item: 'Shell Bell', nature: 'Quiet', evs: { hp: 20, spa: 252 }, moves: ['Hyper Voice'] }],
    ['Magikarp', 'Feebas'].map(species => ({ species, ability: 'Swift Swim', level: 50, evs: { hp: 252, atk: 1 }, moves: ['Splash'] })),
  ], ['team 12', 'team 12'], [['move 1 -2, move 1', 'move 1, move 1']], 0);
  assert(game.observed.some(l => l.includes('|61/100|[from] item: Shell Bell')));
  game.sets[0][1].evs.hp = 252;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
