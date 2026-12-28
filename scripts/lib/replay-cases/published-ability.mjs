import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const view = (ability, channel) => played('gen3ou', [
    [{ species: 'Aerodactyl', gender: 'M', ability, moves: ['Protect'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
  ], ['move 1', 'move 1'], [], channel).observed;
  const published = view('Pressure', -1), other = view('Rock Head', -1);
  assert(published.some(line => line.endsWith('|Pressure|[silent]')));
  assert(!verifiedReplay(published, other).match);
  const hidden = view('Pressure', 0);
  assert(verifiedReplay(hidden, view('Rock Head', 0)).match);
  const publicLine = published.find(line => line.endsWith('|Pressure|[silent]'));
  const historical = hidden.toSpliced(hidden.indexOf('|turn|1'), 0, publicLine);
  assert(verifiedReplay(historical, hidden, false, published).match);
  assert(!verifiedReplay(historical, hidden, false, other).match);
  assert(verifiedReplay(hidden, historical).match);

  // The full log publishes both leads. A reversed order has to guide
  // the search before the fresh replay verifies the completed team.
  const team = spe => [{ species: 'Zapdos', ability: 'Pressure', moves: ['Protect'], evs: { hp: 252, spe } }];
  const pair = spe => played('gen3ou', [team(spe), team(100)], ['move 1', 'move 1'], [], -1);
  const game = pair(252), reversed = pair(0);
  assert(!verifiedReplay(game.observed, reversed.observed).match);
  const trial = await searchReplay({ ...game, sets: reversed.sets, known: [true, true], maxTrials: 1 });
  assert(!trial.built.report.complete);
  assert.equal(trial.built.report.diffs[0].expected, game.observed.find(l => l.includes('|Pressure|')));
};
