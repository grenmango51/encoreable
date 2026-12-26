import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { battleLines } from '../protocol.mjs';

export default async function ({ played, searchReplay }) {
  const play = (formatid, fast, channel) => played(formatid, [
    [{ species: 'Slowking', ability: 'Regenerator', moves: ['Substitute', 'Surf'] },
      { species: 'Vulpix', ability: 'Flash Fire', moves: ['Tail Whip'], level: 5 },
      { species: 'Sinistcha', ability: 'Hospitality', moves: ['Protect'], evs: fast ? { spe: 252 } : { def: 252 }, nature: 'Timid' }],
    [{ species: 'Vaporeon', ability: 'Water Absorb', moves: ['Growl'] },
      { species: 'Charmander', ability: 'Blaze', moves: ['Growl'], level: 5 },
      { species: 'Iron Hands', ability: 'Quark Drive', moves: ['Protect'], item: 'Booster Energy', evs: { spe: 252 }, nature: 'Jolly' }],
  ], ['team 123', 'team 123'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 1, move 1'],
    ['pass, switch 3', 'pass, switch 3']], channel);
  const format = 'gen9doublesou';
  for (const channel of [0, 1]) {
    const today = fast => battleLines(play(format, fast, channel).observed);
    const old = today(true);
    assert.notDeepEqual(today(false), old);
    const then = formatWhenPlayed(format, ['|t:|1708267708', ...old]);
    assert(!formatWhenPlayed(format, ['|t:|1798256081', ...old]).includes('delayedenergymod'));
    for (const fast of [false, true]) {
      const game = play(then, fast, channel);
      assert.deepEqual(battleLines(game.observed), old);
      const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 2 });
      assert(built.report.complete, JSON.stringify({ channel, fast, diff: built.report.diffs[0] }));
    }
  }
}
