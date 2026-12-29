import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  const { observed } = played('gen9ou', [
    [{ species: 'Gardevoir', ability: 'Trace', moves: ['Calm Mind'] },
      { species: 'Moltres', ability: 'Pressure', moves: ['U-turn'] }],
    [{ species: 'Sandy Shocks', ability: 'Protosynthesis', moves: ['Stealth Rock'] },
      { species: 'Weavile', ability: 'Pressure', moves: ['Swords Dance'] }],
  ], ['team 12', 'team 12'], [['switch 2', 'move 1'], ['move 1', 'switch 2'], ['switch 2', '']], 0);
  const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1740676396' : l);
  const at = lines.findIndex(l => l.includes('|[from] ability: Trace|'));
  assert.equal(lines[at + 1], '|-ability|p1a: Gardevoir|Pressure');
  assert.deepEqual(inTodaysLines(lines.toSpliced(at, 0, lines[at + 1])), lines);
  assert.deepEqual(inTodaysLines(observed), observed);

  // Nothing to copy on the first entrance. On the second the copy used
  // to come before entry damage, even when arriving via another move.
  for (const hazard of ['Stealth Rock', 'Spikes']) {
    const { observed } = played('gen9ou', [
      [{ species: 'Gardevoir', ability: 'Trace', moves: ['Calm Mind'] },
        { species: 'Moltres', ability: 'Pressure', moves: ['U-turn'] }],
      [{ species: 'Sandy Shocks', ability: 'Protosynthesis', moves: [hazard] },
        { species: 'Pelipper', ability: 'Drizzle', moves: ['Roost'] }],
    ], ['team 12', 'team 12'], [['switch 2', 'move 1'], ['move 1', 'switch 2'], ['switch 2', '']], 0);
    const lines = observed.map(line => line.startsWith('|t:|') ? '|t:|1740676396' : line);
    const at = lines.findIndex(line => line.includes('|[from] ability: Trace|'));
    assert(lines[at - 1].endsWith(`|[from] ${hazard}`));
    const older = lines.toSpliced(at - 1, 2, lines[at].replace('|Trace|', '|'), lines[at - 1]);
    assert.deepEqual(inTodaysLines(older), lines);
    assert.deepEqual(inTodaysLines(lines), lines);
  }

  // Entry conditions also include an announced stat drop. An ability
  // with a silent start could announce both lines twice across a heal.
  for (const heal of [false, true]) {
    const { observed } = played('gen9ou', [
      [{ species: 'Porygon2', ability: 'Trace', moves: ['Recover'] },
        { species: 'Cresselia', ability: 'Levitate', moves: ['Lunar Dance', 'Calm Mind'] }],
      [{ species: 'Sandy Shocks', ability: 'Protosynthesis', moves: ['Earth Power', 'Stealth Rock'] },
        heal ? { species: 'Kingambit', ability: 'Supreme Overlord', moves: ['Swords Dance'] } :
          { species: 'Ribombee', ability: 'Shield Dust', moves: ['Sticky Web'] }],
    ], ['team 12', 'team 12'], heal ?
      [['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'switch 2'], ['switch 2', '']] :
      [['switch 2', 'switch 2'], ['move 2', 'move 1'], ['switch 2', 'move 1']], 0);
    const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1740676396' : l);
    const at = lines.findLastIndex(l => l.includes('|[from] ability: Trace|'));
    assert(lines[at - 2].startsWith(heal ? '|-heal|' : '|-activate|'));
    const repeat = heal ? lines.slice(at + 1, at + 3) : [];
    const old = lines.toSpliced(at - 2, 3, ...repeat, lines[at], ...lines.slice(at - 2, at));
    assert.deepEqual(inTodaysLines(old), lines);
    assert.deepEqual(inTodaysLines(lines), lines);
    assert.deepEqual(inTodaysLines(observed), observed);
  }

  // Both entrants start the same ability. Only the original waits
  // until after the copy and its effect have both been announced.
  const leads = played('gen9doublesou', [
    [{ species: 'Flamigo', ability: 'Costar', moves: ['Protect'] },
      { species: 'Krookodile', ability: 'Anger Point', moves: ['Protect'] }],
    [{ species: 'Porygon2', ability: 'Trace', moves: ['Protect'] },
      { species: 'Snorlax', ability: 'Immunity', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [], 0, '1,2,3,4').observed;
  const dated = leads.map(l => l.startsWith('|t:|') ? '|t:|1734600000' : l);
  const i = dated.findIndex(l => l.includes('|[from] ability: Trace|'));
  const [copy, effect, original] = dated.slice(i, i + 3);
  assert(effect.startsWith('|-copyboost|p2a:') && original.startsWith('|-copyboost|p1a:'));
  const told = copy.replace('|Trace|[from]', '|[from]');
  for (const old of [[original, effect, told], [effect, told, original]]) {
    assert.deepEqual(inTodaysLines(dated.toSpliced(i, 3, ...old)), dated);
  }
  assert.deepEqual(inTodaysLines(leads), leads);
};
