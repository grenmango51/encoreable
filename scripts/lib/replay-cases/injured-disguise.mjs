import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // The revealed user came in at 12%. The earlier stay accounts
  // for that HP, and the one before it for the 6% on that entry.
  const game = played('gen9ou@@@hproundeddownmod', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', item: 'Leftovers', evs: { spe: 252 },
      nature: 'Timid', moves: ['Substitute', 'Shadow Ball'] },
      { species: 'Hawlucha', ability: 'Unburden', moves: ['Swords Dance'] },
      { species: 'Slowking-Galar', ability: 'Regenerator', moves: ['Substitute'] }],
    [{ species: 'Kingambit', ability: 'Supreme Overlord', moves: ['Kowtow Cleave', 'Swords Dance'],
      evs: { atk: 252 }, nature: 'Adamant' }],
  ], ['team 123', 'team 1'], [...Array.from({ length: 5 }, () => ['move 1', 'move 1']),
    ['switch 2', 'move 2'], ['switch 2', 'move 2'], ['switch 2', 'move 2'], ['switch 2', 'move 1']], 0, '1,2,3,7');
  assert.deepEqual(game.observed.filter(l => l.startsWith('|switch|p1a: Slowking|')).map(l => l.split('|')[4]),
    ['100/100', '6/100', '12/100']);
  assert(game.observed.some(l => l.startsWith('|replace|p1a: Zoroark|')));
  const sets = [readOff(game)[0], game.sets[1]];
  const { built } = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 2 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  // With two that can wear a disguise, one that comes back healthier need not be the one that left: no Regenerator.
  const two = played('gen9ou', [
    [{ species: 'Zoroark', ability: 'Illusion', moves: ['Substitute'] }, { species: 'Zorua-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] }, { species: 'Mienshao', ability: 'Inner Focus', moves: ['Swords Dance'] }],
    [{ species: 'Landorus-Therian', ability: 'Intimidate', moves: ['Stealth Rock', 'Swords Dance'] }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 123', 'team 21'], [['move 1', 'move 1'], ['switch 3', 'move 1'], ['move 1', 'switch 2']], 0);
  assert.deepEqual(two.observed.filter(l => l.startsWith('|switch|p1a: ')).map(l => l.split('|').slice(2, 5).join()), ['p1a: Mienshao,Mienshao, F,100/100', 'p1a: Mienshao,Mienshao, F,100/100']);
  const { ability, boxes } = readOff(two)[0].find(set => set.species === 'Mienshao');
  assert.deepEqual([ability, boxes.ability], ['Inner Focus', 'read'], two.observed.join('\n'));
};
