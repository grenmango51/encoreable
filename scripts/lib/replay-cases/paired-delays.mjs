import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';
import { inferEVs } from '../inference/evs.mjs';

export default async ({ played, searchReplay }) => {
  const team = spe => [{ species: 'Slowking', ability: 'Regenerator', moves: ['Future Sight', 'Calm Mind'], evs: { hp: 252, spe } }];
  for (const channel of [0, 1, 2]) for (const spe of [0, 252]) {
    const game = played('gen9ou', [team(spe), team(252 - spe)], ['team 1', 'team 1'],
      [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 2']], channel);
    const now = game.observed, first = now.findIndex(l => l.startsWith('|-end|') && l.endsWith('|move: Future Sight'));
    assert.ok(first > 0 && now[first + 3].startsWith('|-end|'));
    const reversed = now.slice();
    reversed.splice(first, 0, ...reversed.splice(first + 3, 3));
    const observed = reversed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
    assert(!verifiedReplay(reversed, now).match);
    assert(!verifiedReplay(reversed.filter(l => !l.startsWith('|t:|')), now).match);
    assert(!verifiedReplay(observed.with(first, observed[first + 3]), now).match);
    assert(verifiedReplay(observed, now).match);
    assert(!verifiedReplay(observed, now.with(first + 2, now[first + 2].replace(/\d+\//, '1/'))).match);
    assert(!verifiedReplay(observed, now.toSpliced(first + 1, 1)).match);
    const options = { ...game, observed, battleDate: '2024-02-18' };
    const playback = await searchReplay({ ...options, known: [true, true], maxTrials: 1 });
    assert(playback.built.report.complete, JSON.stringify(playback.built.report.diffs[0]));
    assert.equal(playback.built.report.reorderedSlots, 3);
    if (channel === 1 && spe === 0) {
      const result = await inferEVs({ ...options, known: [true, false] }, playback, {
        fielded: [], candidatesFor: (s, i, field) => [game.sets[s][i][field]],
      });
      assert(result.complete);
      assert(result.checks.some(c => c.what === 'Stat evidence' && c.turn === 3));
      assert(result.pokemon.find(p => p.id === 'p2:0').contains(team(252)[0].evs, 'Serious'));
    }
  }

  // One side takes no damage. The other faints before that immunity in the old log.
  const safe = { species: 'Weavile', ability: 'Pressure', moves: ['Swords Dance'] };
  const target = { species: 'Mankey', ability: 'Vital Spirit', moves: ['Bulk Up'] };
  const pair = played('gen9ou', [[...team(0), safe], [...team(252), target]], ['team 12', 'team 12'],
    [['move 1', 'move 1'], ['switch 2', 'switch 2'], ['move 1', 'move 1']], 0);
  const old = pair.observed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
  const at = old.indexOf('|-immune|p1a: Weavile') - 1;
  assert(at > 0 && old[at + 5] === '|faint|p2a: Mankey');
  old.splice(at, 0, ...old.splice(at + 2, 4));
  assert(verifiedReplay(old, pair.observed).match);
  assert(!verifiedReplay(old.with(at + 5, '|-immune|p2a: Mankey'), pair.observed).match);
  const swapped = await searchReplay({ ...pair, observed: old, known: [true, true], maxTrials: 1 });
  assert(swapped.built.report.complete);
  assert.equal(swapped.built.report.reorderedSlots, 3);

  // A faint can also end a volatile belonging to the target.
  // Its announcement travels with that hit and must still match.
  const boosted = { species: 'Great Tusk', level: 60, ability: 'Protosynthesis', item: 'Booster Energy', moves: ['Bulk Up'] };
  const last = played('gen9ou', [[...team(0), boosted], [...team(252), safe]], ['team 12', 'team 12'],
    [['move 1', 'move 1'], ['switch 2', 'switch 2'], ['move 1', 'move 1']], 0);
  const ended = last.observed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
  const first = ended.indexOf('|-immune|p2a: Weavile') - 1;
  assert.equal(ended[first + 6], '|-end|p1a: Great Tusk|Protosynthesis|[silent]');
  ended.splice(first, 0, ...ended.splice(first + 2, 5));
  assert(verifiedReplay(ended, last.observed).match);
  assert(!verifiedReplay(ended.toSpliced(first + 4, 1), last.observed).match);
  const delayed = await searchReplay({ ...last, observed: ended, known: [true, true], maxTrials: 1 });
  assert(delayed.built.report.complete);
  assert.equal(delayed.built.report.reorderedSlots, 3);

  // The target of one attack has already fainted. Only the hint moves.
  const failed = played('gen9ou', [[...team(0), { ...safe, moves: ['Ice Spinner'] }], [...team(252), { ...target, level: 1 }]],
    ['team 12', 'team 12'], [['move 1', 'move 1'], ['switch 2', 'switch 2'], ['move 1', 'move 1']], 0);
  const earlier = failed.observed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
  const hit = earlier.indexOf('|-immune|p1a: Weavile') - 1;
  assert(hit > 0 && earlier[hit + 2].startsWith('|-hint|'));
  earlier.splice(hit, 0, ...earlier.splice(hit + 2, 1));
  assert(verifiedReplay(earlier, failed.observed).match);
  assert(!verifiedReplay(earlier.with(hit, '|-hint|Something else.'), failed.observed).match);
  const missed = await searchReplay({ ...failed, observed: earlier, known: [true, true], maxTrials: 1 });
  assert(missed.built.report.complete);
  assert.equal(missed.built.report.reorderedSlots, 3);

  // The actor who moved second can be the first to receive a hit.
  const mew = spe => [{ species: 'Mew', ability: 'Synchronize', moves: ['Future Sight', 'Calm Mind', 'Agility'], evs: { hp: 252, spe } }];
  const game = played('gen9nationaldex', [mew(0), mew(80)], ['team 1', 'team 1'],
    [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 3', 'move 2']], 0);
  const observed = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
  const { built } = await searchReplay({ ...game, observed, known: [true, true], maxTrials: 1 });
  assert(built.report.complete);
  assert.equal(built.report.reorderedSlots, undefined);
};
