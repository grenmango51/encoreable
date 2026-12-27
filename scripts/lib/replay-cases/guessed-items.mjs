import assert from 'node:assert/strict';
import { guessTeam, checkedTeam } from '../replay-teams.mjs';

export default ({ played, readOff }) => {
  const game = played('gen3ou', [
    [{ species: 'Volbeat', ability: 'Swarm', item: 'Leftovers', moves: ['Tail Glow', 'Baton Pass'] },
      { species: 'Swellow', ability: 'Guts', moves: ['Focus Energy', 'Baton Pass'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1'], ['switch 2', ''], ['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  const [team] = readOff(game);
  team[1].boxes.assumedItems = ['Liechi Berry'];
  const sets = guessTeam(game.formatid, team, null);
  checkedTeam(game.formatid, sets.map(set => ({ ...set, evs: { hp: 4 } })), 'p1');
  assert.equal(sets[0].item, 'Leftovers');
  assert.equal(sets[1].boxes.item, 'assumed');
  assert(sets.every(set => set.moves.includes('Baton Pass') && !set.boxes.standIns.includes('Baton Pass')));
};
