import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { battleLines } from '../protocol.mjs';
import { readHits } from '../inference/hit-fit.mjs';
import { withoutAttackingItems } from '../inference/replay-search.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

// A later heal asks for a different maximum. The two attackers can
// both have been guessed to hold items that change their earlier hits.
export default async ({ played }) => {
  const match = item => played('gen9ou', [
    [{ species: 'Reuniclus', ability: 'Regenerator', moves: ['Calm Mind'], item: 'Leftovers', evs: { hp: 252, def: 252 } }],
    [{ species: 'Mimikyu', ability: 'Disguise', moves: ['Shadow Sneak'], item },
      { species: 'Ceruledge', ability: 'Flash Fire', moves: ['Shadow Sneak'], item }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1']], -1);
  const from = match('Expert Belt'), to = match('');
  const replay = game => reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)) });
  const built = await replay(from), real = await replay(to);
  assert(built.report.complete && real.report.complete);
  const slots = from.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name, items: ['Expert Belt'] })));
  const [before, after] = [from, to].map(game => splitTurns(battleLines(game.observed)));
  const index = after[3].findLastIndex(line => line.startsWith('|-heal|'));
  const diff = { turn: 3, index, expected: after[3][index], actual: before[3][index] };
  const trial = { built, sets: from.sets }, maxima = new Map([[slots[0], 252]]);
  const read = trial => readHits(trial, slots, after, -1, diff);
  const damage = ({ lines }) => lines.filter(line => line.hit).map(line => line.hit.amount);
  const initial = await read(trial), expected = damage(await read({ built: real }));
  assert.equal(expected.length, 2);
  assert(damage(initial).every((amount, i) => amount !== expected[i]));
  const other = withoutAttackingItems(trial, initial.hits, maxima);
  assert.deepEqual(other.sources, slots.slice(1));
  assert.deepEqual(damage(await read(other)), expected);
  assert.deepEqual(damage(await read(trial)), damage(initial));
  slots[1].items = [];
  assert.equal(withoutAttackingItems(trial, initial.hits, maxima), undefined);
};
