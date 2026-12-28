import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Battle Bond fits the opening, but its event fixes Special Attack
  // at 31 IVs. Torrent allows a low enough IV for both hits on the ally.
  const game = played('gen9doublesou', [
    [{ species: 'Hariyama', ability: 'Thick Fat', moves: ['Knock Off'] },
      { species: 'Incineroar', ability: 'Intimidate', evs: { atk: 4 }, moves: ['Fake Out'] }],
    [{ species: 'Greninja', gender: 'M', ability: 'Torrent', item: 'Covert Cloak', nature: 'Jolly', ivs: { spa: 0 },
      evs: { spe: 252 }, moves: ['Water Shuriken'] },
      { species: 'Palossand', ability: 'Water Compaction', item: 'Weakness Policy', evs: { hp: 108, spd: 252 }, moves: ['Amnesia'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1 1', 'move 1 -2, move 1']], 0, '198,370,234,255');
  const [, theirs] = readOff(game);
  theirs[0].ability = 'Battle Bond';
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], theirs], known: [true, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
