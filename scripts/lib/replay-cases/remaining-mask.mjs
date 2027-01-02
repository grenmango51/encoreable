import assert from 'node:assert/strict';
import { unmaskIllusion } from '../protocol.mjs';

export default ({ played }) => {
  // The replacement leaves without choosing a move. Try the surviving
  // Illusion user on this stay, or the first again after a revival.
  for (const revived of [false, true]) {
    const { observed, sets } = played('gen9nationaldex', [
      [{ species: 'Zorua', ability: 'Illusion', level: 1, moves: ['Nasty Plot'] },
        { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
        { species: 'Pawmot', ability: 'Iron Fist', moves: ['Revival Blessing'] },
        { species: 'Heatran', ability: 'Flash Fire', moves: ['Stealth Rock'] }],
      [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Rapid Spin', 'Stealth Rock'] }],
    ], ['team 1234', 'team 1'], [['move 1', 'move 1'], ...(revived ?
      [['switch 3', ''], ['move 1', 'move 2'], ['switch 3', ''], ['switch 3', 'move 2']] :
      [['switch 2', '']]), ['switch 4', 'move 2']], 0);
    const members = sets[0].map(set => ({ name: set.name, moves: new Set(), illusion: set.ability === 'Illusion' }));
    const first = observed.indexOf('|faint|p1a: Zorua');
    const at = observed.findIndex((line, i) => i > first && line.startsWith('|switch|p1a: Heatran|'));
    assert(first > 0 && at > first);
    const sheets = { p1: { members } };
    assert.equal(unmaskIllusion(observed, sheets).lines[at], observed[at]);
    const trial = unmaskIllusion(observed, sheets, new Set([at]));
    assert.equal(trial.lines[at].split('|')[2], revived ? 'p1a: Zorua' : 'p1a: Zoroark');
  }
};
