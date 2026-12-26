import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { readHits } from '../inference/hit-fit.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen3ou', [
    [{ species: 'Breloom', ability: 'Effect Spore', moves: ['Seismic Toss', 'Leech Seed'] }],
    [{ species: 'Kadabra', ability: 'Synchronize', level: 40, evs: { hp: 100 }, moves: ['Psychic', 'Calm Mind'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2']], 0);
  const { sets } = game;
  const built = await reconstruct({ ...game, packedTeams: sets.map(t => Teams.pack(t)) });
  assert(built.report.complete);
  const turns = splitTurns(battleLines(game.observed)), turn = turns.length - 1;
  const slots = sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.species, max: null }));
  const { hits, lines } = await readHits({ built }, slots, turns, 0, { turn, index: turns[turn].length });
  // The damage before the knockout left four HP, all returned by the
  // heal. A different last roll must change the transfer as well.
  const [loss, gain] = lines.slice(-2);
  assert.equal(loss.last.now, 4);
  assert.equal(loss.now, 0);
  assert.equal(gain.now - gain.last.now, 4);
  assert.equal(gain.left, loss);
  assert.equal(gain.ofRest.who, slots[1]);
  assert.deepEqual([...new Set(gain.ofRest.sharesOf(3))], [3]);
  const transfer = hits.find(h => h.given?.slot === slots[1] && h.target === slots[0]);
  assert(transfer.exact.amounts(1).flat().includes(4));
};
