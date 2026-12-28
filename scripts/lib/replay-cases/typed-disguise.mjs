import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct, verifiedReplay } from '../reconstruct.mjs';
import { playInput } from '../replay-grade.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Both slots can show the same move. Its type is present in the
  // packed team but absent from the replay.
  const game = played('gen9nationaldex', [
    [{ species: 'Espeon', ability: 'Magic Bounce', moves: ['Hidden Power Fire'] },
      { species: 'Zoroark', ability: 'Illusion', moves: ['Hidden Power'] }],
    [{ species: 'Ferrothorn', ability: 'Iron Barbs', moves: ['Spikes'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.includes('|move|p1a: Espeon|Hidden Power|p2a: Ferrothorn'));
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)), fixedReadings: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(verifiedReplay(game.observed, (await playInput(built.inputLog)).channels[0]).match);
};
