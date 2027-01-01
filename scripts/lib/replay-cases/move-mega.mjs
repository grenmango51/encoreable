import assert from 'node:assert/strict';
import { formatWhenPlayed, setsFromLog } from '../replay-source.mjs';

export default async ({ played, searchReplay }) => {
  const play = (item, hit = false) => played('gen9nationaldex@@@+pokemon:rayquazamega', [
    [{ species: 'Rayquaza', item, ability: 'Air Lock', moves: ['Dragon Dance', 'Dragon Ascent'] }],
    [{ species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'] }],
  ], ['team 1', 'team 1'], [['move 1 mega', 'move 1'], ...hit ? [['move 2', 'move 1']] : []], 0);
  // A move enables this form change. The empty stone field
  // says nothing about the item it actually brought.
  const game = play(''), visible = game => game.observed.filter(l => !l.startsWith('|t:|'));
  for (const item of ['Life Orb', 'Choice Band', 'Leftovers', 'Heavy-Duty Boots']) {
    assert.deepEqual(visible(play(item)), visible(game));
  }
  const formatid = formatWhenPlayed('gen9nationaldex', game.observed);
  assert.match(formatid, /\+pokemon:rayquazamega/);
  const { sets, boxes } = setsFromLog(game.observed, 'p1', formatid, { standIn: true });
  assert.equal(boxes[0].item, 'assumed');
  assert(sets[0].moves.includes('Dragon Ascent'));
  assert.deepEqual(boxes[0].shownMoves, ['Dragon Dance']);
  const revealed = setsFromLog(play('Life Orb', true).observed, 'p1', formatid, { standIn: true });
  assert.equal(revealed.boxes[0].item, 'read');
  assert.equal(revealed.sets[0].item, 'Life Orb');
  const { built } = await searchReplay({ ...game, formatid, sets: [sets, game.sets[1]], known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
