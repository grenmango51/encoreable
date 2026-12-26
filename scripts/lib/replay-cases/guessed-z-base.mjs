import assert from '../soft-assert.mjs';
import { inferEVs } from '../inference/evs.mjs';
import { battleLines } from '../protocol.mjs';

const lines = game => battleLines(game.observed).join('\n');

// The log names a Z-Move and never the move it was made from, whose power it goes by. A rebuild
// that took another one with another spread must not rule out the spread that was really there.
export default async ({ played, searchReplay }) => {
  // The first Pokemon's screen in both: a hidden attacker, then a hidden target of its own Z-Move.
  const given = (move, nature, atk) => [
    [{ species: 'Kleavor', ability: 'Sharpness', moves: ['Swords Dance'], item: 'Leftovers', nature: 'Sassy', evs: { hp: 28, def: 162 } }],
    [{ species: 'Blaziken', ability: 'Speed Boost', moves: [move, 'Knock Off'], item: 'Firium Z', nature, evs: { atk, spe: 252 } }],
  ];
  const taken = (move, nature, hp, def) => [
    [{ species: 'Blaziken', ability: 'Speed Boost', moves: ['Flare Blitz', 'Fire Punch', 'Swords Dance'], item: 'Firium Z', nature: 'Adamant', evs: { atk: 252, spe: 252 } }],
    [{ species: 'Snorlax', ability: 'Immunity', moves: ['Curse'], item: 'Leftovers', nature, evs: { hp, def } }],
  ];
  const cases = [
    [given, ['Fire Punch', 'Adamant', 252], ['Flare Blitz', 'Modest', 116], () => ['move 1', 'move 1 zmove'], ['move 1', 'move 2']],
    [taken, ['2', 'Careful', 252, 4], ['1', 'Impish', 252, 164], args => [`move ${args[0]} zmove`, 'move 1'], ['move 3', 'move 1']],
  ];
  for (const [teams, truth, other, z, next] of cases) {
    const [real, guess] = [truth, other].map(args => played('gen9nationaldex', teams(...args), ['team 1', 'team 1'], [z(args), next], 1));
    assert.equal(lines(guess), lines(real));
    const playback = await searchReplay({ ...guess, known: [true, true], maxTrials: 1 });
    const result = await inferEVs({ ...guess, known: [true, false] }, playback, {
      fielded: [], candidatesFor: (s, i, field) => [guess.sets[s][i][field]],
    });
    assert(result.complete);
    const [set] = real.sets[1];
    assert(result.pokemon.find(p => p.id === 'p2:0').contains(set.evs, set.nature, set.ivs), `${other} ruled out ${truth}`);
  }
};
