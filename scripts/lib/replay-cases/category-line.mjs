import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

// A move that compares the stats of both (Shell Side Arm) says which it went by in its own line, before its damage.
// A play that parts right there is fitted up to that line, and spreads that turn the answer around do not fit it.
export default async ({ played }) => {
  const formatid = 'gen9ou';
  const game = played(formatid, [
    [{ species: 'Slowbro-Galar', ability: 'Regenerator', nature: 'Naughty', evs: { hp: 4, atk: 252 }, moves: ['Shell Side Arm', 'Slack Off'] }],
    [{ species: 'Clefable', ability: 'Unaware', evs: { hp: 252 }, moves: ['Moonlight'] }],
  ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 1', 'move 1']], 0);
  const turns = splitTurns(battleLines(game.observed)), index = turns[2].findIndex(line => line.endsWith('|[anim] Shell Side Arm Physical'));
  assert(index > 0);
  const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ name, side: 'p' + (s + 1), s, i })));
  const read = await readHits({ built: game }, slots, turns, 0, { turn: 2, index });
  assert(!read.hits.length);
  const model = new Battle({ formatid });
  try {
    const unfit = patch => fitHits(model, read.hits, game.sets.map(([set], s) => [{ ...set, level: 100, ...!s && patch }]),
      { training: trainingFor(formatid), near: true, steps: 0, fixed: () => false, ranks: read.ranks, paces: read.paces, chains: read.chains, splits: read.splits }).unfit;
    assert.equal(unfit({}), 0);
    assert.equal(unfit({ nature: 'Modest', evs: { ...game.sets[0][0].evs, atk: 0, spa: 252 } }), 1);
  } finally { model.destroy(); }
};
