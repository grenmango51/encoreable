import assert from 'node:assert/strict';

// A move that reaches two can spare the first what it does to the second. With the die of the first put right
// the next line can look worse than the same drop on the wrong one, and only then is the second die thrown.
export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Amoonguss', ability: 'Regenerator', moves: ['Rage Powder', 'Growth'] }, { species: 'Primarina', ability: 'Torrent', moves: ['Calm Mind', 'Protect'] }],
    [{ species: 'Kingambit', ability: 'Defiant', moves: ['Sucker Punch', 'Protect'] }, { species: 'Enamorus', ability: 'Cute Charm', moves: ['Springtide Storm', 'Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1'], ['move 1, move 1', 'move 1 2, move 1']], 0, '21,5,6,7');
  for (const sampleSeed of [2, 4, 10, 16, 19]) {
    const { built, work } = await searchReplay({ ...game, known: [true, true], sampleSeed, maxTrials: 4 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(work.probes < 40, `${work.probes} plays`);
  }
};
