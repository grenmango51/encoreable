import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // The earlier log always puts the copy after the field. The
  // simulator now starts the two abilities in either order.
  for (const channel of [0, 1, 2]) for (const fast of [true, false]) {
    const game = played('gen9doublesou', [
      [{ species: 'Weezing', ability: 'Neutralizing Gas', level: 5, moves: ['Haze'] },
        { species: 'Cresselia', ability: 'Levitate', moves: ['Calm Mind'] }],
      [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['High Horsepower'] },
        { species: 'Porygon2', ability: 'Trace', moves: ['Recover'], evs: { hp: 4, spe: fast ? 252 : 0 } }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1']], channel);
    const now = game.observed, field = now.find(l => l.includes('|[from] ability: Grassy Surge|'));
    const copy = now.find(l => l.includes('|[from] ability: Trace|'));
    assert(field && copy && now.indexOf(field) - now.indexOf(copy) === (fast ? 1 : -1), now.slice(-14).join('\n'));
    const at = Math.min(now.indexOf(field), now.indexOf(copy));
    const observed = now.toSpliced(at, 2, field, copy).map(l => l.startsWith('|t:|') ? '|t:|1729930653' : l);
    assert(verifiedReplay(observed, now).match);
    assert(!verifiedReplay(observed.with(at + 1, copy.replace('Levitate', 'Pressure')), now).match);
    assert(!verifiedReplay(observed.with(at, field.replace('Grassy Terrain', 'Psychic Terrain')), now).match);
    if (fast) assert(!verifiedReplay(now.toSpliced(at, 2, field, copy), now).match);
    const { built } = await searchReplay({ ...game, observed, known: [true, true], maxTrials: 1 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert.equal(built.report.reorderedSlots, 1);
  }
};
