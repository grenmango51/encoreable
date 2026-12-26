import assert from 'node:assert/strict';
import { evProposals } from '../inference/evs.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { battleLines } from '../protocol.mjs';

// The same hit and fifteen turns of healing and poison agree. Asking
// about every rounded start afresh runs out before the deciding heal.
export default async ({ played, searchReplay }) => {
  const format = 'gen9nationaldex';
  const rest = ['move 1', 'move 2'], boost = ['move 2', 'move 2'];
  const play = hp => played(format, [
    [{ species: 'Reuniclus', ability: 'Regenerator', moves: ['Recover', 'Calm Mind'], item: 'Leftovers', evs: { hp, def: 4 } }],
    [{ species: 'Amoonguss', ability: 'Regenerator', moves: ['Sludge Bomb', 'Growth'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ...Array(6).fill([boost, rest]).flat(), boost, boost, boost], 0, '1,2,3,5');
  const game = play(220), target = battleLines(play(188).observed), actual = battleLines(game.observed);
  const at = actual.findIndex((line, i) => line !== target[i]);
  assert(at > actual.indexOf('|turn|16') && target[at].startsWith('|-heal|'));
  const trial = await searchReplay({ ...game, known: [true, true], maxTrials: 6 });
  assert(trial.built.report.complete);
  const diff = { turn: 16, expected: target[at], actual: actual[at] };
  const [edit] = await evProposals(trial, game.sets[0][0], { side: 'p1', s: 0, i: 0 }, diff,
    game.observed, 0, trainingFor(format), { previousLog: trial.built.rawLog });
  assert(edit);
  assert.deepEqual(battleLines(play(edit.hp).observed), target);
};
