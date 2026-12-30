import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Oricorio-Pom-Pom', ability: 'Dancer', nature: 'Timid', moves: ['Calm Mind'], evs: { hp: 252, spe: 252 } },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] }],
    [{ species: 'Quaquaval', ability: 'Torrent', item: "King's Rock", moves: ['Aqua Step'], evs: { hp: 252, atk: 252, spe: 6 } },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1']], 0, '1,2,3,8');
  // Oricorio already used its own move before the hit that made it flinch.
  assert(game.observed.includes('|cant|p1a: Oricorio|flinch|[from] ability: Dancer'));
  const [, foes] = readOff(game);
  foes.forEach((set, i) => Object.assign(set, game.sets[1][i]));
  foes[0].item = '';
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], foes], known: [true, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));

  // The opposite mismatch: the caller appears on the flinch line
  // even when an earlier attack supplied the secondary effect.
  const protectedCall = played('gen9doublesou', [
    [{ species: 'Oricorio-Pom-Pom', ability: 'Dancer', item: 'Covert Cloak', moves: ['Calm Mind'] },
     { species: 'Volcarona', ability: 'Flame Body', nature: 'Timid', evs: { spe: 252 }, moves: ['Quiver Dance'] }],
    [{ species: 'Sableye', ability: 'Prankster', moves: ['Fake Out'] },
     { species: 'Slowbro', ability: 'Oblivious', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1']], 0);
  assert(protectedCall.observed.includes('|move|p1a: Oricorio|Quiver Dance|p1a: Oricorio|[from] ability: Dancer'));
  Object.assign(protectedCall.sets[0][0], { item: '', boxes: { item: 'assumed' } });
  const result = await searchReplay({ ...protectedCall, known: [false, true], maxTrials: 4 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
