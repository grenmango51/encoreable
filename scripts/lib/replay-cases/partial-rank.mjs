import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // After the Attack drop, lowering Speed too far still makes Defence win.
  const game = played('gen9doublesou', [
    [{ species: 'Serperior', ability: 'Contrary', nature: 'Timid', evs: { spe: 252 }, moves: ['Growth'] },
      { species: 'Arbok', ability: 'Intimidate', nature: 'Timid', item: 'Choice Scarf', evs: { spe: 252 }, moves: ['Coil'] }],
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Splash'] },
      { species: 'Gouging Fire', ability: 'Protosynthesis', item: 'Booster Energy', nature: 'Adamant', evs: { spe: 252 }, moves: ['Dragon Dance'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-start|p2b: Gouging Fire|protosynthesisspe'));
  Object.assign(game.sets[0][1], { item: '', nature: '', boxes: { item: 'assumed' } });
  Object.assign(game.sets[1][1], { nature: 'Jolly', evs: { atk: 252, spe: 252 } });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
