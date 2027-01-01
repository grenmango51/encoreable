import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readHits, rollsFor } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Both rolls happen at the same log position. A private fit of
  // just the second recipient still has to edit the second draw.
  const play = seed => played('gen9doublesou', [
    [{ species: 'Sylveon', gender: 'M', ability: 'Cute Charm', moves: ['Hyper Voice'] },
      { species: 'Slowking', gender: 'M', ability: 'Own Tempo', moves: ['Calm Mind'] }],
    [{ species: 'Hariyama', gender: 'M', ability: 'Guts', moves: ['Bulk Up'] },
      { species: 'Conkeldurr', gender: 'M', ability: 'Guts', moves: ['Bulk Up'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0, '1,2,3,' + seed);
  const game = play(8), after = play(6);
  const replay = (source, pins) => reconstruct({ ...source, packedTeams: source.sets.map(team => Teams.pack(team)), pins,
    maxProbes: 64 });
  const built = await replay(game);
  assert(built.report.complete);
  const turns = splitTurns(battleLines(after.observed));
  const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const { lines } = await readHits({ built }, slots, turns, 0, { turn: 2, index: 0 });
  const [first, second] = lines.filter(l => l.hit);
  assert.equal(first.hit.rolledAt, second.hit.rolledAt);
  const model = new Battle({ formatid: game.formatid }), rolls = rollsFor(model, { lines: lines.filter(l => l.who === second.who) }, built.dice, game.sets, game.sets, trainingFor(game.formatid));
  model.destroy();
  const { pins } = built;
  const changed = await replay({ ...game, observed: after.observed }, { ...pins, turns: { ...pins.turns, ...rolls.turns }, subs: { ...pins.subs, ...rolls.subs } });
  assert(changed.report.complete, JSON.stringify(changed.report.diffs[0]));
  assert.deepEqual(changed.pins.subs, { ...pins.subs, ...rolls.subs });
};
