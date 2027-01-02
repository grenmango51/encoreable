import assert from 'node:assert/strict';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { createRequire } from 'node:module';
import { readHits, fitHits, rollsFor } from '../inference/hit-fit.mjs';
import { playedAgain } from '../inference/what-if.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');
const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

export default async ({ played }) => {
  const play = (hp, item) => played('gen9ou', [
    [{ species: 'Arcanine', ability: 'Flash Fire', nature: 'Adamant', moves: ['Howl', 'Flare Blitz'],
      evs: { hp: item ? 224 : 0, atk: 252 }, ivs: { hp: item ? 31 : 25 } }],
    [{ species: 'Chansey', ability: 'Natural Cure', item, evs: { hp, def: 4 }, moves: ['Seismic Toss'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  for (const item of ['', 'Rocky Helmet']) {
    const high = play(252, item), low = play(0, item);
    const index = splitTurns(battleLines(high.observed))[2].findIndex(line => line.includes('|[from] Recoil'));
    const loss = game => splitTurns(battleLines(game.observed))[2][index];
    assert.equal(loss(high), '|-damage|p1a: Arcanine|0 fnt|[from] Recoil');
    assert.equal(loss(low), '|-damage|p1a: Arcanine|1/100|[from] Recoil');
    const { formatid } = high, model = new Battle({ formatid }), training = trainingFor(formatid);
    const slots = high.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
    try {
      for (const game of [high, low]) for (const set of game.sets.flat()) set.level = 100;
      // The full recoil can exceed the remaining HP. In either
      // direction only the original maximum fits the last display.
      for (const [game, guess] of [[high, low], [low, high]]) {
        const turns = splitTurns(battleLines(game.observed));
        const { log, pins } = await playedAgain({ built: { inputLog: guess.inputLog, pins: { subs: {} } } }, guess.sets.map(team => Teams.pack(team)), turns, 0, true);
        const { hits, chains, lines } = await readHits({ sets: guess.sets, built: { inputLog: guess.inputLog, pins, log: extractChannelMessages(log.join('\n'), [-1])[-1], held: true } }, slots, turns, 0, { turn: 2, index: turns[2].length });
        for (const sets of [game.sets, guess.sets]) {
          const fit = fitHits(model, hits, sets, { training, fixed: () => true, health: true, chains, steps: 0 });
          assert.equal(fit.unfit === 0, sets === game.sets);
          assert.equal(Boolean(rollsFor(model, { lines, jointRolls: true }, [], sets, guess.sets, training)), sets === game.sets);
        }
      }
    } finally { model.destroy(); }
  }
};
