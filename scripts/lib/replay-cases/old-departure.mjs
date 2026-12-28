import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { battleLines } from '../protocol.mjs';

export default function ({ played }) {
  const mon = (species, ability, more = {}) => ({ species, ability, moves: ['Protect'], ...more });
  const old = (teams, choices) => ['|t:|1708267708', ...battleLines(played('gen9doublesou', teams,
    teams.map(team => 'team ' + '1234'.slice(0, team.length)), choices, 0).observed).filter(l => !l.startsWith('|t:|'))];
  for (const faint of [false, true]) {
    const weak = { level: 5 };
    const game = old([
      [mon('Garchomp', 'Rough Skin', { moves: ['Earthquake', 'Protect'] }), mon('Weezing', 'Neutralizing Gas', { ...weak, moves: ['Haze'] }),
        mon('Slowbro', 'Regenerator')],
      [mon('Porygon2', 'Trace'), mon('Amoonguss', 'Regenerator', { ...weak, moves: ['Growth'] })],
    ], [[faint ? 'move 1, move 1' : 'move 2, switch 3', 'move 1, move 1']]);
    const at = game.findIndex(l => l.includes('|[from] ability: Trace|'));
    assert(at > 0 && game[at - 1].endsWith('|ability: Neutralizing Gas'));
    assert(game[at + 1].startsWith(faint ? '|faint|' : '|switch|'));
    const delayed = game.toSpliced(at, 2, game[at + 1], game[at]);
    assert.deepEqual(inTodaysLines(delayed), game);
    assert.deepEqual(inTodaysLines(game), game);
  }
  // The other ability resumed immediately, before the second switch.
  const rain = old([
    [mon('Weezing', 'Neutralizing Gas'), mon('Garchomp', 'Rough Skin'), mon('Porygon2', 'Trace'), mon('Corviknight', 'Pressure')],
    [mon('Pelipper', 'Drizzle'), mon('Metagross', 'Clear Body')],
  ], [['switch 4, switch 3', 'move 1, move 1']]);
  const copy = rain.findIndex(l => l.includes('|[from] ability: Trace|'));
  assert(copy > 0 && rain[copy - 1].startsWith('|-weather|') && rain[copy + 1].startsWith('|switch|'), rain.slice(-17).join('\n'));
  assert.deepEqual(inTodaysLines(rain.toSpliced(copy, 2, rain[copy + 1], rain[copy])), rain);
  assert.deepEqual(inTodaysLines(rain), rain);

  // A copy made possible by the arrival stays after it.
  const arrived = old([
    [mon('Garchomp', 'Rough Skin'), mon('Weezing', 'Neutralizing Gas'), mon('Porygon2', 'Trace')],
    [mon('Slowbro', 'Regenerator'), mon('Amoonguss', 'Regenerator')],
  ], [['move 1, switch 3', 'move 1, move 1']]);
  assert(arrived.some(l => l.includes('|[from] ability: Trace|')));
  assert.deepEqual(inTodaysLines(arrived), arrived);

  const game = old([
    [mon('Meowscarada', 'Overgrow'), mon('Blissey', 'Natural Cure', { item: 'Flame Orb' }),
      mon('Great Tusk', 'Protosynthesis'), mon('Slowbro', 'Regenerator')],
    [mon('Torkoal', 'Drought'), mon('Dondozo', 'Unaware')],
  ], [['move 1, move 1', 'move 1, move 1'], ['switch 3, switch 4', 'move 1, move 1']]);
  assert(game.some(l => l.includes('|[from] ability: Natural Cure')));
  assert.deepEqual(inTodaysLines(game), game);
}
