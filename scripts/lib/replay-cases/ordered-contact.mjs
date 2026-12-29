import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The guessed Scarf restores the order but exposes the attacker
  // to the helmet. Keep the protection while changing Speed.
  const game = played('gen9ou', [
    [{ species: 'Samurott-Hisui', ability: 'Sharpness', item: 'Protective Pads', moves: ['Razor Shell'],
      nature: 'Adamant', evs: { atk: 252, spe: 252 } }],
    [{ species: 'Landorus-Therian', ability: 'Intimidate', item: 'Rocky Helmet', teraType: 'Water',
      moves: ['Swords Dance'], nature: 'Adamant', evs: { hp: 252, atk: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1 terastallize']], 0);
  Object.assign(game.sets[0][0], { level: 100, item: 'Choice Scarf', evs: { atk: 252, hp: 252 }, boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
