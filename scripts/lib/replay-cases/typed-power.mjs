import assert from 'node:assert/strict';

// Two hits on a known defence. Keep the attacker's observed type and
// change the power of the second hit without spoiling the first.
export default async ({ played, readOff, searchReplay }) => {
  for (const [ivs, maxTrials] of [
    [{ spa: 30, spd: 30, spe: 29 }, 11],
    [{ spa: 28, spd: 28, spe: 31 }, 18],
  ]) {
    const game = played('gen3ou', [
      [{ species: 'Salamence', ability: 'Intimidate', moves: ['Earthquake', 'Hidden Power Flying'],
        nature: 'Adamant', evs: { hp: 116, atk: 252, spe: 140 }, ivs: { hp: 30, atk: 30, def: 30, ...ivs } }],
      [{ species: 'Forretress', ability: 'Sturdy', moves: ['Spikes'] }],
    ], ['move 1', 'move 1'], [['move 2', 'move 1']], 2);
    const [user] = readOff(game)[0], { moves, evs, nature } = game.sets[0][0];
    Object.assign(user, { moves, evs, nature });
    const { built } = await searchReplay({ ...game, sets: [[user], game.sets[1]], known: [false, true], maxTrials });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
