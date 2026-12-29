import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The same glove that lets Protect stop a hit can leave a
  // helmet silent on the first move and active on the second.
  const check = async (target, atk, choices) => {
    const game = played('gen9nationaldex', [
      [{ species: 'Urshifu-Rapid-Strike', ability: 'Unseen Fist', item: 'Punching Glove', nature: 'Adamant',
        moves: ['Surging Strikes', 'Trailblaze'], evs: { hp: 252, atk } }],
      [target],
    ], ['team 1', 'team 1'], choices, 0);
    Object.assign(game.sets[0][0], { level: 100, item: 'Protective Pads', boxes: { item: 'assumed' } });
    const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 14 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  };
  await check({ species: 'Melmetal', ability: 'Iron Fist', moves: ['Protect'] }, 252, [['move 1', 'move 1']]);
  await check({ species: 'Dragonite', ability: 'Multiscale', item: 'Rocky Helmet', nature: 'Bold',
    moves: ['Roost'], evs: { hp: 252, def: 252 } }, 156, [['move 1', 'move 1'], ['move 2', 'move 1']]);
};
