import assert from 'node:assert/strict';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played, searchReplay }) => {
  const formatid = 'gen9nationaldex@@@!speciesclause';
  const game = played(formatid, [
    [{ species: 'Raichu', ability: 'Static', item: 'Air Balloon', moves: ['Nasty Plot'] },
     { species: 'Raichu-Alola', ability: 'Surge Surfer', item: 'Electric Seed', moves: ['Calm Mind'] },
     { species: 'Slowbro', ability: 'Oblivious', moves: ['Teleport'] }],
    [{ species: 'Tapu Koko', ability: 'Electric Surge', moves: ['Agility'] }],
  ], ['team 213', 'team 1'], [['move 1', 'move 1'], ['switch 3', 'move 1'],
    ['move 1', 'move 1'], ['switch 3', ''], ['switch 2', 'move 1'], ['move 1', 'move 1']], 0);
  const { sets, boxes } = setsFromLog(game.observed, 'p1', formatid, { standIn: true });
  assert.deepEqual(sets.slice(0, 2).map(s => s.name), ['Raichu', 'Raichu']);
  assert.deepEqual(sets.slice(0, 2).map(s => s.item), ['Air Balloon', 'Electric Seed']);
  assert.deepEqual(boxes.slice(0, 2).map(b => b.shownMoves), [['Nasty Plot'], ['Calm Mind']]);
  const { built } = await searchReplay({ ...game, sets: [sets, game.sets[1]], known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
