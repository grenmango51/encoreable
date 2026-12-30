import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Moving investment from Rhyperior to Blissey can preserve
  // both hits before the switch while changing the one after it.
  const play = (def, iv) => played('gen9doublesou', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'], evs: { hp: 252, def } },
     { species: 'Rhyperior', ability: 'Lightning Rod', moves: ['Guard Split', 'Swords Dance'], ivs: { def: iv } },
     { species: 'Gardevoir', ability: 'Synchronize', moves: ['Calm Mind'] }],
    [{ species: 'Haxorus', ability: 'Mold Breaker', moves: ['Protect', 'Dragon Claw'], evs: { atk: 252 } },
     { species: 'Umbreon', ability: 'Synchronize', moves: ['Calm Mind'] }],
  ], ['team 123', 'team 12'], [
    ['move 1, move 1 -1', 'move 1, move 1'], ['move 1, move 2', 'move 2 2, move 1'],
    ['move 1, switch 3', 'move 2 1, move 1'], ['move 1, switch 3', 'move 2 2, move 1'],
  ], 0, '1,2,3,1');
  const game = play(120, 1), guess = play(0, 31);
  const hits = g => g.observed.filter(l => l.startsWith('|-damage|'));
  assert.deepEqual(hits(game).slice(0, 2), hits(guess).slice(0, 2));
  assert.notEqual(hits(game)[2], hits(guess)[2]);
  const { built } = await searchReplay({ ...game, sets: guess.sets, known: [false, true], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
