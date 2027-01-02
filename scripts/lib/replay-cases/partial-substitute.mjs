import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Neither attack shows its damage. Only the heal from the second
  // reveals how much the first one left in the Substitute.
  const play = atk => played('gen9ou', [
    [{ species: 'Araquanid', ability: 'Water Bubble', evs: { atk, hp: 4 }, moves: ['Leech Life'] },
      { species: 'Primarina', ability: 'Torrent', moves: ['Draining Kiss'] }],
    [{ species: 'Kyurem', ability: 'Pressure', moves: ['Substitute', 'Ice Beam'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'move 1']], 0);
  const from = play(0), to = play(252);
  const slots = from.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const built = await reconstruct({ ...from, packedTeams: from.sets.map(team => Teams.pack(team)) });
  assert(built.report.complete);
  const [before, after] = [from, to].map(game => splitTurns(battleLines(game.observed)));
  const index = after[3].findLastIndex(line => line.startsWith('|-heal|'));
  const diff = { turn: 3, index, expected: after[3][index], actual: before[3][index] };
  assert.notEqual(diff.expected, diff.actual);
  const { hits, chains } = await readHits({ built }, slots, after, 0, diff);
  assert.equal(hits.find(h => h.key === `3|${index}`)?.raises.slot, slots[0]);
  const { formatid } = from, model = new Battle({ formatid });
  for (const set of [from, to].flatMap(({ sets }) => sets.flat())) set.level = 100;
  const unfit = [from, to].map(({ sets }) => fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => true, chains, steps: 0 }).unfit);
  model.destroy();
  assert(unfit[0] && !unfit[1], JSON.stringify(unfit));
};
