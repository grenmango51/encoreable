import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { formatWhenPlayed } from '../replay-source.mjs';

const require = createRequire(import.meta.url);
const { Battle, Teams } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

export default () => {
  const b = new Battle({
    formatid: 'gen3ou@@@+item:quickclaw', seed: '10,2,3,4',
    p1: { name: 'A', team: Teams.pack([{ species: 'Venusaur', ability: 'Overgrow', item: 'Leftovers', moves: ['Leech Seed', 'Protect'] }]) },
    p2: { name: 'B', team: Teams.pack([{ species: 'Magneton', ability: 'Magnet Pull', item: 'Quick Claw', moves: ['Thunderbolt'] },
      { species: 'Skarmory', ability: 'Keen Eye', moves: ['Spikes'] }]) },
  });
  try {
    b.p1.active[0].hp = 130;
    b.p2.active[0].hp = 48;
    b.makeChoices('move 1', 'move 1');
    b.makeChoices('move 2', 'move 1');
    const lines = extractChannelMessages(b.log.join('\n'), [0])[0].filter(l => !l.startsWith('|t:|'));
    lines.unshift('|t:|' + Date.parse('2026-05-01') / 1000);
    const i = lines.indexOf('|faint|p2a: Magneton');
    assert(i > 0 && lines[i + 1].startsWith('|-heal|p1a: Venusaur'));
    assert(!formatWhenPlayed('gen3ou', lines.slice(0, i)).includes('+item:quickclaw'));
    assert(formatWhenPlayed('gen3ou', lines).includes('+item:quickclaw'));
  } finally { b.destroy(); }
};
