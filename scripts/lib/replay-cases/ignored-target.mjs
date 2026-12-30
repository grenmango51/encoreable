import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A move that checks its target's queued action can fail before
  // it names the redirector, who has already moved.
  for (const [species, ability, move, reply, level] of [
    ['Primeape', 'Vital Spirit', 'Seismic Toss', 'Amnesia', 100],
    ['Sableye', 'Prankster', 'Sucker Punch', 'Earthquake', 10],
  ]) {
    const game = played('gen9doublesou', [
      [{ species, ability, item: 'Safety Goggles', moves: [move] },
       { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] }],
      [{ species: 'Sinistcha', ability: 'Hospitality', moves: ['Rage Powder'] },
       { species: 'Snorlax', level, ability: 'Thick Fat', moves: [reply] }],
    ], ['team 12', 'team 12'], [['move 1 2, move 1', 'move 1, move 1']], 0);
    assert(game.observed.includes(`|move|p1a: ${species}|${move}|p2b: Snorlax`));
    const [team] = readOff(game);
    team.forEach((s, i) => Object.assign(s, game.sets[0][i]));
    team[0].item = '';
    const { built } = await searchReplay({ ...game, sets: [team, game.sets[1]], known: [false, true], maxTrials: 3 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
