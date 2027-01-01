import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

// A battle from before a regulation lost a Pokemon shows it in the preview, and that alone lets it back in. Under
// today's rules by themselves no team with it is legal, so a closed side could not even be guessed.
export default async ({ played, bench, spare }) => {
  const formatid = 'gen9championsvgc2026regmd';
  const game = played(`${formatid}@@@+pokemon:landorus`, [
    [{ species: 'Milotic', ability: 'Marvel Scale', evs: { hp: 32 }, moves: ['Protect'] }, spare, ...bench],
    [{ species: 'Landorus', ability: 'Sand Force', evs: { hp: 32, atk: 20 }, moves: ['Protect', 'Rock Slide'] }, spare, ...bench],
  ], ['team 1234', 'team 1234'], [['move 1, move 1', 'move 2, move 1']], 1);
  const [hidden] = setsFromLog(game.observed, 'p2', formatid, { standIn: true, channel: 1 }).sets;
  // That it holds nothing is told, or every item would be tried.
  hidden.boxes.item = 'read';
  const sets = game.sets.with(1, game.sets[1].with(0, hidden));
  const { complete, stop, pokemon } = await inferSpreads({ ...game, formatid, sets, known: [true, false], threads: 1, budgetScale: 0.1 });
  assert(complete, stop);
  const read = pokemon.find(({ id }) => id === 'p2:0'), { evs, nature } = game.sets[1][0];
  assert(read.contains({ evs, nature }));
};
