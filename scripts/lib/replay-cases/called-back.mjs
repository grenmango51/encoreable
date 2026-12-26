import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog, settledEntrances } from '../replay-source.mjs';

// A Zoroark seen as Houndoom moves first, and Pursuit catches it on its way out. Showdown leaves the Illusion of
// one being called back as it is, so that hit does not prove the slow Houndoom on the bench to be the fast one.
export default async ({ played }) => {
  const formatid = 'gen9nationaldex', evs = { spe: 252 };
  const zoroark = { species: 'Zoroark', ability: 'Illusion', nature: 'Timid', evs, moves: ['Nasty Plot'] };
  const houndoom = { species: 'Houndoom', ability: 'Flash Fire', nature: 'Quiet', ivs: { spe: 0 }, moves: ['Nasty Plot'] };
  const krookodile = { species: 'Krookodile', ability: 'Moxie', nature: 'Jolly', evs, moves: ['Stealth Rock', 'Pursuit'] };
  const garchomp = { species: 'Garchomp', ability: 'Rough Skin', moves: ['Swords Dance'] };
  const game = played(formatid, [[krookodile], [zoroark, garchomp, houndoom]], ['team 1', 'team 123'],
    [['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 2', 'move 1']], 1), { observed } = game;
  assert(observed.some(line => /^\|-damage\|p2a: Houndoom\|[1-9]/.test(line)) && !observed.some(line => line.startsWith('|replace|')));
  const { sets } = setsFromLog(observed, 'p2', formatid, { standIn: true, channel: 1 });
  assert(!settledEntrances(observed, formatid, 'p2', sets.findIndex(set => set.species === 'Zoroark')));
  const { complete, pokemon } = await inferSpreads({ ...game, sets: [game.sets[0], sets], known: [true, false] });
  assert(complete);
  for (const [i, real] of game.sets[1].entries()) assert(pokemon.find(p => p.id === `p2:${i}`).contains(real.evs, real.nature, real.ivs), real.species);
};
