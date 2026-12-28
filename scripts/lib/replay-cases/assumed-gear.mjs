import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The returning lead used its item on entry. An earlier stay that
  // might have been a disguise leaves it a candidate for Zoroark too.
  const game = played('gen9ou', [
    [{ species: 'Iron Valiant', ability: 'Quark Drive', item: 'Booster Energy', moves: ['Psychic'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', item: 'Heavy-Duty Boots', evs: { hp: 252, spa: 252, spe: 6 }, moves: ['Nasty Plot'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] }],
    [{ species: 'Scizor', ability: 'Swarm', moves: ['Bullet Punch', 'Knock Off', 'Swords Dance'] }],
  ], ['team 123', 'team 1'], [['switch 3', 'move 3'], ['switch 3', 'move 3'], ['switch 2', 'move 1'], ['move 1', 'move 2']], 0);
  const [ours] = readOff(game);
  assert.deepEqual(ours[1].boxes.assumedItems, ['Booster Energy', 'Heavy-Duty Boots']);
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
