import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Porygon-Z', ability: 'Adaptability', item: 'Normalium Z', moves: ['Shadow Ball', 'Conversion'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 2 zmove', 'move 1']], 0);
  const sets = readOff(game);
  sets[1] = game.sets[1];
  const user = sets[0][0];
  Object.assign(user, { moves: ['Conversion'], ability: 'Adaptability' });
  user.boxes.standIns = [];
  const older = game.observed.slice();
  const i = older.findIndex(l => l.includes('|Z-Conversion|'));
  const [move] = older.splice(i, 1);
  older.splice(i + 5, 0, move + '|[zeffect]');
  assert.deepEqual(inTodaysLines(game.observed), game.observed);
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 30 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.deepEqual(inTodaysLines(older), game.observed);
};
