import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target can fit the earlier order by taking points from
  // defence. Slowing the attacker frees them for the next hit
  // after the same spread move has already damaged an ally.
  const game = played('gen9doublesou', [
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Toxic', 'Recover'], evs: { hp: 252, def: 252 }, nature: 'Bold' },
     { species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Fake Out', 'Swords Dance'] }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', item: 'Weakness Policy', moves: ['Protect', 'Dragon Dance'],
       nature: 'Adamant', evs: { hp: 252, atk: 252 } },
     { species: 'Mew', ability: 'Synchronize', item: 'Iron Ball', evs: { hp: 252, spd: 252 }, ivs: { atk: 0, spe: 0 },
       moves: ['Trick Room', 'Bulldoze'], nature: 'Calm' }],
  ], ['team 12', 'team 12'], [['move 1 2, move 1 1', 'move 1, move 1'], ['move 2, move 2', 'move 2, move 2']], 0, '1,2,3,8');
  assert(game.observed.includes('|-damage|p1a: Toxapex|95/100'));
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((set, i) => Object.assign(set, game.sets[s][i], { level: 100 })));
  sets[0][0].nature = sets[1][1].item = sets[1][1].nature = '';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 100 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
