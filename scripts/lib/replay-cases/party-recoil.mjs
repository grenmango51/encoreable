import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fittingRolls, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns, verifiedReplay } from '../reconstruct.mjs';
import { playInput } from '../replay-grade.mjs';
import { atLine } from '../rng-control.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, searchReplay }) => {
  // All six HP histories constrain the same attacker's recoil. Each
  // switch can bring back a target whose earlier rolls still matter.
  const play = seed => played('gen3ou', [
    [['Snorlax', 'Thick Fat'], ['Blissey', 'Natural Cure'], ['Wailord', 'Water Veil'],
      ['Slaking', 'Truant'], ['Walrein', 'Thick Fat'], ['Hariyama', 'Thick Fat']]
      .map(([species, ability]) => ({ species, ability, gender: 'M', evs: { hp: 252, def: 252 }, nature: 'Bold', moves: ['Rest'] })),
    [{ species: 'Jirachi', nature: 'Bold', ivs: { atk: 0 }, evs: { hp: 252, def: 252 },
      ability: 'Serene Grace', moves: ['Double-Edge', 'Wish'], item: 'Leftovers' }],
  ], ['move 1', 'move 1'], Array.from({ length: 15 }, (_, i) => ['switch ' + (2 + i % 5), 'move 1']), 0, seed);

  for (const [seed, s, i, hp] of [[45, 0, 3, 228], [46, 1, 0, 236]]) {
    const game = play('1,2,3,' + seed);
    for (const set of game.sets.flat()) set.level = 100;
    game.sets[s][i].evs.hp = hp;
    const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }

  // With the teams fixed, require several other faces in one pass.
  // They must still reproduce every later switch, recoil and recovery.
  // The second history needs the offered heal even at full HP.
  for (const seed of ['1,2,3,33', '1,2,3,38']) {
    const game = play(seed);
    const options = { ...game, seed, packedTeams: game.sets.map(team => Teams.pack(team)) };
    const built = await reconstruct(options);
    assert(built.report.complete);
    const turns = splitTurns(battleLines(game.observed));
    const slots = game.sets.flatMap((team, s) => team.map(({ species }, i) => ({ s, i, side: 'p' + (s + 1), name: species })));
    const { lines } = await readHits({ built }, slots, turns, 0, { turn: 16, index: turns[16].length });
    fittingRolls(lines, built.dice);
    const dice = lines.flatMap(line => line.hit?.die || []).filter((_, i) => i % 3 === 0);
    assert.equal(dice.length, 6);
    const retry = fittingRolls(lines, built.dice, new Set(dice.map(d => d.i + ' ' + d.value)));
    for (const die of dice) assert(die.i in retry.subs && retry.subs[die.i] !== die.value);
    // Play the proposed faces directly. Reconstruction itself can
    // replace a requested roll while trying to match the log.
    const input = built.inputLog.filter(line => !line.startsWith('>rng at '));
    input.splice(1, 0, atLine({ ...built.pins.subs, ...retry.subs }));
    const { channels, errors } = await playInput(input);
    assert.deepEqual(errors, []);
    assert(verifiedReplay(game.observed, channels[0], true, channels[-1]).match);
  }
};
