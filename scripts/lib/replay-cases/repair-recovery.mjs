import assert from '../soft-assert.mjs';
import { evProposals } from '../inference/evs.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { battleLines } from '../protocol.mjs';

// The same hit prints 49% for two maxima. A different amount is
// recovered at the second, so reusing the first amount misses it.
export default async function ({ played, searchReplay }) {
  const format = 'gen9doublesou';
  const mon = (species, ability, moves, hp = 252) => ({ species, ability, moves, evs: { hp, def: 4 } });
  const play = hp => played(format, [
    [mon('Hatterene', 'Magic Bounce', ['Calm Mind', 'Life Dew']), mon('Sinistcha', 'Heatproof', ['Calm Mind'], hp)],
    [mon('Arcanine', 'Flash Fire', ['Agility', 'Flare Blitz']), mon('Slowbro', 'Regenerator', ['Calm Mind'])],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 1'],
    ['move 2, move 1', 'move 2 2, move 1']], 0);
  const game = play(0), target = play(12);
  const trial = await searchReplay({ ...game, known: [true, true], maxTrials: 6 });
  assert(trial.built.report.complete);
  const heal = log => log.find(line => line.startsWith('|-heal|p1b'));
  const diff = { turn: 3, expected: heal(target.observed), actual: heal(game.observed) };
  assert.notEqual(diff.expected, diff.actual);
  const [edit] = await evProposals(trial, game.sets[0][1], { side: 'p1', s: 0, i: 1 }, diff,
    game.observed, 0, trainingFor(format));
  assert.deepEqual(battleLines(play(edit.hp).observed), battleLines(target.observed));
}
