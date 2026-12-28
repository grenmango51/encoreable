import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Venusaur', ability: 'Overgrow', nature: 'Timid', moves: ['Giga Drain', 'Hidden Power Ice'],
      evs: { hp: 252, def: 6, spe: 252 }, ivs: { atk: 30, def: 30 } }],
    [{ species: 'Salamence', ability: 'Intimidate', nature: 'Hardy', moves: ['Wish'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 0);
  const [user] = readOff(game)[0];
  Object.assign(user, { nature: 'Timid', moves: ['Giga Drain', 'Hidden Power Dragon'],
    evs: { hp: 252, atk: 0, def: 6, spa: 0, spd: 0, spe: 252 }, ivs: { atk: 30 } });
  const result = await searchReplay({ ...game, sets: [[user], game.sets[1]], known: [false, true], maxTrials: 3 });
  assert(result.built.report.complete);
  await earlierTarget({ played, readOff, searchReplay });
};

async function earlierTarget({ played, readOff, searchReplay }) {
  // Bug and Ghost both print super effective on the first target.
  // The Attack that reproduces the later hit needs a different item
  // and the weaker of the two, even though both types are physical.
  const game = played('gen3ou', [
    [{ species: 'Flygon', ability: 'Levitate', item: 'Choice Band', moves: ['Hidden Power Ghost', 'Earthquake'],
      nature: 'Adamant', evs: { atk: 248, spe: 252 }, ivs: { def: 30, spd: 30 } },
    { species: 'Skarmory', ability: 'Keen Eye', moves: ['Spikes'] }],
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Recover'], evs: { hp: 252, def: 232 } },
    { species: 'Swampert', ability: 'Torrent', moves: ['Foresight', 'Curse'], evs: { hp: 252, def: 252 } }],
  ], ['move 1', 'move 1'], [['switch 2', 'switch 2'], ...Array.from({ length: 12 }, () => ['move 1', 'move 1']),
    ['switch 2', 'move 2'], ['move 2', 'move 2']], 0, '1,2,3,1');
  const [ours] = readOff(game);
  Object.assign(ours[0], { item: '', nature: 'Adamant', moves: ['Hidden Power Bug', 'Earthquake'] });
  Object.assign(ours[1], game.sets[0][1]);
  const start = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true] }, null, { opening: 1 });
  const { built, work } = start.more ? await start.more(() => true) : start;
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 24, String(work.rebuilds));
}
