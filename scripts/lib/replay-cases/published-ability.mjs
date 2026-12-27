import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';

export default ({ played }) => {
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
};
