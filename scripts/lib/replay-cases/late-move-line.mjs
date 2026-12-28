import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // A locked action that fails without printing its own move line
  // lets Showdown amend the last line of the previous turn.
  const game = played('gen9nationaldex', [
    [{ species: 'Corviknight', ability: 'Unnerve', moves: ['Iron Defense'] }],
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Bide'] }],
  ], ['team 1', 'team 1'], Array.from({ length: 3 }, () => ['move 1', 'move 1']), 0);
  const packedTeams = game.sets.map(team => Teams.pack(team));
  const amended = game.observed.find(l => l.includes('|Iron Defense||[still]'));
  assert(amended);
  const run = await reconstruct({ ...game, packedTeams });
  assert(run.report.complete, JSON.stringify(run.report.diffs[0]));
  assert(run.rawLog.includes(amended));
  const original = game.observed.map(l => l === amended ? l.replace('||[still]', '|p1a: Corviknight') : l);
  const wrong = await reconstruct({ ...game, observed: original, packedTeams, maxDieBacktracks: 1 });
  assert(!wrong.report.complete);
  assert.equal(wrong.report.diffs[0].turn, 2);
};
