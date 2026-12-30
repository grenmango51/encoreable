import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // After the first hit agrees, the next one can need a change of
  // Attack or maximum together with a Speed read only by the first.
  const games = [
    ...[[529, 236, 0, 116, 220], [536, 32, 160, 224, 0]].map(([seed, atk, speed, hp, spe]) => played('gen9nationaldex', [
      [{ species: 'Ferrothorn', ability: 'Iron Barbs', nature: 'Sassy', moves: ['Gyro Ball', 'Knock Off', 'Stealth Rock'],
        evs: { hp: 4, atk, spe: speed } }],
      [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Toxic Spikes'], evs: { hp, spe } }],
    ], ['team 1', 'team 1'], [...Array(14).fill(['move 3', 'move 1']), ['move 1', 'move 1'], ['move 2', 'move 1']], 0, '1,2,3,' + seed)),
    played('gen9ou', [
      [{ species: 'Forretress', ability: 'Sturdy', nature: 'Brave', moves: ['Gyro Ball', 'Earthquake', 'Stealth Rock'],
        evs: { hp: 4, atk: 188 } }],
      [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Toxic Spikes'], evs: { hp: 36, spe: 236 } }],
    ], ['team 1', 'team 1'], [...Array(14).fill(['move 3', 'move 1']), ['move 1', 'move 1'], ['move 2', 'move 1']], 0, '1,2,3,557'),
  ];
  for (const game of games) {
    for (const set of game.sets.flat()) set.level = 100;
    const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 24, pause: true });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
