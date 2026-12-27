import assert from 'node:assert/strict';
import { formatWhenPlayed, setsFromLog } from '../replay-source.mjs';

export default function ({ played }) {
  const format = 'gen9doublesou@@@+move:acupressure';
  const { observed } = played(format, [
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Taunt'] },
      { species: 'Slowbro', ability: 'Own Tempo', moves: ['Calm Mind'] }],
    [{ species: 'Pincurchin', ability: 'Electric Surge', moves: ['Acupressure'] },
      { species: 'Slowking', ability: 'Own Tempo', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 -1, move 1']], 0);
  assert(observed.includes('|cant|p2a: Pincurchin|move: Taunt|Acupressure'));
  const historical = formatWhenPlayed('gen9doublesou', observed);
  assert.equal(historical, format);
  const { sets } = setsFromLog(observed, 'p2', historical, { standIn: true });
  assert(sets[0].moves.includes('Acupressure'));
}
