import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { checkedTeam } from '../replay-teams.mjs';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou@@@!obtainablemisc', [
    [{ species: 'Raging Bolt', ability: 'Protosynthesis', item: 'Leftovers', nature: 'Modest',
      evs: { hp: 4, spa: 252, spe: 252 }, ivs: { atk: 0 }, moves: ['Dragon Pulse', 'Calm Mind'] }],
    [{ species: 'Sinistcha', ability: 'Heatproof', item: 'Leftovers', nature: 'Bold',
      evs: { hp: 252, def: 252, spd: 4 }, moves: ['Strength Sap', 'Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 1']], 0);
  assert(game.observed.includes('|-heal|p2a: Sinistcha|38/100'));
  const at = date => [`|t:|${Date.parse(date) / 1000}`, ...game.observed.filter(l => !l.startsWith('|t:|'))];
  const observed = at('2023-12-24'), formatid = formatWhenPlayed('gen9ou', observed);
  assert.doesNotThrow(() => checkedTeam(formatid, game.sets[0], 'p1'));
  assert.throws(() => checkedTeam(formatWhenPlayed('gen9ou', at('2024-02-01')), game.sets[0], 'p1'), /Attack IVs/);
  // Removing the whole clause would let this teammate in too.
  const other = { species: 'Zapdos', ability: 'Pressure', moves: ['Protect'], evs: { hp: 252 },
    ivs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 } };
  assert.equal(checkedTeam(formatid, [...game.sets[0], other], 'p1', { trial: true }), null);
  // An existing event table became mandatory at a later date. A
  // preview can need both exceptions, only the later one or neither.
  const team = [...game.sets[0], { species: 'Enamorus', ability: 'Contrary', shiny: true,
    moves: ['Protect'], ivs: { atk: 0 }, evs: { hp: 252 } }];
  const mixed = played('gen9ou@@@!obtainablemisc', [team, game.sets[1]],
    ['team 12', 'team 1'], [['switch 2', 'move 1']], 0);
  const allowed = date => {
    const lines = [at(date)[0], ...mixed.observed.filter(l => !l.startsWith('|t:|'))];
    const id = formatWhenPlayed('gen9ou', lines);
    return [...team, other].map(set => !!checkedTeam(id, [set], 'p1', { trial: true }));
  };
  assert.deepEqual(allowed('2023-12-24'), [true, true, false]);
  assert.deepEqual(allowed('2024-06-05'), [false, true, false]);
  assert.deepEqual(allowed('2025-02-11'), [false, false, false]);
  const undated = game.observed.filter(l => !l.startsWith('|t:|'));
  assert(!formatWhenPlayed('gen9ou', undated).includes('!obtainablemisc'));
  assert(!formatWhenPlayed('gen9ou', [observed[0], '|poke|p1|Pikachu, F|']).includes('!obtainablemisc'));
  const old = { ...game, formatid, observed };
  const { built } = await searchReplay({ ...old, sets: readOff(old), known: [false, false], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
