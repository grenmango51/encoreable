import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Upper Hand reveals what Kingambit chose before fainting. The next
  // move lacks a target because it failed against the other slot.
  const game = played('gen9doublesou', [
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Psychic'] },
      { species: 'Flamigo', gender: 'M', ability: 'Scrappy', item: 'Choice Band', evs: { atk: 252 }, moves: ['Upper Hand'] }],
    [{ species: 'Kingambit', gender: 'M', ability: 'Defiant', moves: ['Iron Head', 'Kowtow Cleave', 'Swords Dance', 'Sucker Punch'] },
      { species: 'Raging Bolt', ability: 'Protosynthesis', moves: ['Thunderclap'] }],
  ], ['team 12', 'team 12'], [['move 1 2, move 1 1', 'move 4 2, move 1 2']], 0);
  assert(game.observed.includes('|faint|p2a: Kingambit'));
  assert(game.observed.some(l => l.includes('|Thunderclap||[still]')));
  const result = await searchReplay({ ...game, known: [false, false], maxTrials: 4 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
