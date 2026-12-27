import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, bench }) => {
  // Both choices disappear. After the Speed boost only the second
  // slot's late choice lets the flinches appear in the recorded order.
  const team = pair => [...pair, ...bench].map(set => ({ ...set, gender: 'M', evs: { hp: 32 } }));
  const game = played('gen9championsdoublesou', [
    team([
      { species: 'Kingambit', ability: 'Pressure', moves: ['Kowtow Cleave', 'Poison Jab', 'Stone Edge', 'Iron Head'] },
      { species: 'Armarouge', ability: 'Weak Armor', moves: ['Wide Guard', 'Aura Sphere', 'Expanding Force', 'Trick Room'] },
    ]),
    team([
      { species: 'Sneasler', ability: 'Unburden', moves: ['Rock Slide'] },
      { species: 'Volcarona', ability: 'Flame Body', moves: ['Quiver Dance'] },
    ]),
  ], ['team 123456', 'team 123456'], [['move 3 +2, move 4', 'move 1, switch 3']], 2, '1,2,3,91');
  assert.deepEqual(game.observed.filter(l => l.startsWith('|cant|')),
    ['|cant|p1a: Kingambit|flinch', '|cant|p1b: Armarouge|flinch']);
  const built = await reconstruct({
    ...game, packedTeams: game.sets.map(team => Teams.pack(team)), guessed: ['p1'],
    maxVariants: 24, maxProbes: 32, maxBacktracks: 0, maxDieBacktracks: 0,
    stopAtMismatch: true, fixedReadings: true, directed: 0.03,
  });
  assert(built.report.complete);
};
