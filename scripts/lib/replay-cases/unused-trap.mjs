import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  for (const [species, ability, immune] of [['Sableye', 'Keen Eye', true], ['Slowbro', 'Regenerator', false]]) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Zygarde-10%', ability: 'Aura Break', moves: ['Thousand Waves'] }],
      [{ species, ability, moves: [immune ? 'Recover' : 'Slack Off'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0);
    const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1750000000' : l);
    const old = lines.filter(l => !l.endsWith('|trapped'));
    assert.equal(old.length + 1, lines.length);
    assert.deepEqual(inTodaysLines(lines), lines);
    assert.deepEqual(inTodaysLines(old), immune ? lines : old);
  }

  // The target can announce an ability before taking the hit,
  // then change forme after the trap announcement.
  const busted = played('gen9nationaldex', [
    [{ species: 'Zygarde-10%', ability: 'Aura Break', moves: ['Thousand Waves'] }],
    [{ species: 'Mimikyu', ability: 'Disguise', moves: ['Swords Dance'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const prior = busted.observed.map(l => l.startsWith('|t:|') ? '|t:|1750000000' : l);
  const at = prior.indexOf('|-activate|p2a: Mimikyu|trapped');
  assert(at > 0 && prior[at + 1].startsWith('|detailschange|'));
  assert.deepEqual(inTodaysLines(prior.toSpliced(at, 1)), prior);
  assert.deepEqual(inTodaysLines(prior), prior);

  // An item can be consumed before the damage is displayed.
  const { observed } = played('gen9nationaldex', [
    [{ species: 'Zygarde-10%', ability: 'Aura Break', moves: ['Thousand Waves'], item: 'Choice Band', evs: { atk: 252 } }],
    [{ species: 'Gengar', ability: 'Cursed Body', item: 'Focus Sash', moves: ['Counter'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1750000000' : l);
  assert(lines.includes('|-enditem|p2a: Gengar|Focus Sash'));
  assert(lines.includes('|-activate|p2a: Gengar|trapped'));
  assert.deepEqual(inTodaysLines(lines), lines);
  assert.deepEqual(inTodaysLines(lines.filter(l => !l.endsWith('|trapped'))), lines);
};
