import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // The earlier disguise broke. Later the real teammate and a second
  // disguised user have the same appearance but different entry items.
  const game = played('gen9ou', [
    [{ species: 'Zorua', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', item: 'Air Balloon', moves: ['Nasty Plot'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] },
      { species: 'Heatran', ability: 'Flash Fire', moves: ['Stealth Rock'] }],
    [{ species: 'Dusclops', ability: 'Pressure', moves: ['Night Shade', 'Haze'] }],
  ], ['team 1234', 'team 1'], [['move 1', 'move 1'], ['switch 3', 'move 2'], ['switch 4', 'move 2'],
    ['move 1', 'move 2'], ['switch 4', 'move 2'], ['switch 2', 'move 2']], 0);
  assert(game.observed.includes('|-item|p1a: Heatran|Air Balloon'));
  const sets = readOff(game);
  sets[1] = game.sets[1];
  for (const i of [0, 1, 3]) {
    assert.equal(sets[0][i].boxes.item, 'assumed');
    assert(sets[0][i].boxes.assumedItems?.includes('Air Balloon'));
  }
  // When the disguise breaks on that stay the item does have an owner.
  const exposed = played(game.formatid, [game.sets[0], [{ species: 'Dusclops', ability: 'Pressure', moves: ['Ice Punch'] }]],
    ['team 2134', 'team 1'], [['move 1', 'move 1']], 0);
  assert(exposed.observed.some(l => l.startsWith('|replace|p1a: Zoroark|')));
  const [team] = readOff(exposed);
  assert.equal(team[1].boxes.item, 'read');
  assert.equal(team[1].item, 'Air Balloon');
  const { built } = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 30 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
