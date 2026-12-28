import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Battle, Teams } = require('pokemon-showdown');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');

export default async ({ readOff, searchReplay }) => {
  // Before 7ad9c4519 an explicit gender survived validation.
  const formatid = 'gen3ou';
  const player = (name, species, ability, gender) => ({ name,
    team: Teams.pack([{ species, gender, ability, moves: ['Calm Mind'], evs: { hp: 252 } }]) });
  const b = new Battle({ formatid, seed: '1,2,3,4',
    p1: player('A', 'Suicune', 'Pressure', 'F'), p2: player('B', 'Jirachi', 'Serene Grace') });
  try {
    b.makeChoices('move 1', 'move 1');
    const observed = extractChannelMessages(b.log.join('\n'), [0])[0].filter(l => !l.startsWith('|t:|'));
    assert(observed.some(l => l.includes('|Suicune, F|')));
    const game = { formatid, observed, channel: 0, playerNames: ['A', 'B'], sampleSeed: 1, threads: 1 };
    const tryAt = async battleDate => (await searchReplay({ ...game, battleDate,
      sets: readOff(game), known: [false, false], maxTrials: 5 })).built.report.complete;
    assert(await tryAt('2025-08-03T00:00:00.000Z'));
    assert(!await tryAt('2025-10-01T00:00:00.000Z'));
    assert(!await tryAt(null));
  } finally { b.destroy(); }
};
