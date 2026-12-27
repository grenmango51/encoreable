import assert from 'node:assert/strict';

// Two tosses can leave the same display either side of the
// attacker's power threshold. Its first hit limits Attack as well.
export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen3ou', [
    [{ species: 'Heracross', ability: 'Swarm', item: 'Salac Berry', nature: 'Adamant',
      moves: ['Endure', 'Rock Slide', 'Megahorn'], evs: { atk: 252, spe: 252, spd: 4 }, ivs: { hp: 30 } }],
    [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Bold',
      moves: ['Thunder Wave', 'Seismic Toss'], evs: { hp: 252, def: 252 } }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2'], ['move 3', 'move 2']], 0, '3,2,3,4');
  assert(game.observed.includes('|-damage|p1a: Heracross|34/100 par'));
  assert(game.observed.includes('|faint|p2a: Blissey'));
  const sets = readOff(game);
  sets[1] = game.sets[1];
  const { moves, nature, ability, item } = game.sets[0][0];
  Object.assign(sets[0][0], { moves, nature, ability, item });
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 80 });
  assert(built.report.complete);
};
