import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { evidencePass } from '../inference/evidence.mjs';
import { containsSpread, freshKnowledge, intersectKnowledge, spreadsLeft, tighten } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

// An Encore gives its target another action, at a place its own choice had
// nothing to do with. Everybody else in that turn, and what is sent in at the
// end of it, still goes by Speed; where the target acted tells nothing.
export default async ({ played, bench }) => {
  const formatid = 'gen9championsdoublesou', dex = Dex.forFormat(formatid);
  const plain = { ability: 'Unaware', nature: 'Serious' };
  const read = async (ours, theirs, choices) => {
    const game = played(formatid, [[...ours, ...bench], [...theirs, ...bench]], ['team 123456', 'team 123456'], choices, 2);
    assert(game.observed.some(line => /^\|-start\|p1b: .*\|Encore$/.test(line)));
    const knowledge = new Map(game.sets.flatMap((team, s) => team.map((set, i) => [
      `p${s + 1}:${i}`, freshKnowledge(set, s === 1, false, dex)])));
    const pass = await evidencePass({ inputLog: game.inputLog, observed: battleLines(game.observed), channel: 2,
      knowledge, cache: new Map(), record: false });
    assert.equal(pass.cutoff, null);
    return [0, 1].map((i) => {
      const id = `p1:${i}`, kn = knowledge.get(id), before = spreadsLeft(kn), rec = pass.recs.find(r => r.id === id);
      intersectKnowledge(kn, rec.keys, rec.flat, rec.ties, null, rec.natureSupport);
      tighten(kn);
      const real = game.sets[0][i];
      assert(containsSpread(kn, real.evs, real.nature));
      return { before, left: spreadsLeft(kn), at: spe => containsSpread(kn, { ...real.evs, spe }, real.nature) };
    });
  };

  // The first to move came before the Encore, and both went by Speed.
  const [first, slow] = await read([
    { species: 'Clefable', ...plain, evs: { spe: 20 }, moves: ['Calm Mind', 'Protect'] },
    { species: 'Torkoal', nature: 'Serious', ability: 'Shell Armor', evs: { hp: 1 }, moves: ['Iron Defense', 'Amnesia'] },
  ], [
    { species: 'Clefable', ...plain, evs: { spe: 12 }, moves: ['Encore', 'Protect'] },
    { species: 'Snorlax', nature: 'Serious', ability: 'Thick Fat', evs: { hp: 1 }, moves: ['Protect', 'Curse'] },
  ], [['move 1, move 1', 'move 2, move 1'], ['move 1, move 2', 'move 1 2, move 2']]);
  assert(!first.at(11) && first.at(12));
  assert.equal(slow.left, slow.before);

  // The target comes before a faster one with Protect, and after a slower one
  // with Avalanche. Of the other two, which both moved after the Encore, the
  // one that came first was no slower. In the first turn no two whose Speed is
  // open move at the same priority.
  for (const [move, spe, early] of [['Protect', 0, 'Focus Punch'], ['Avalanche', 32, 'Protect']]) {
    const [other, target] = await read([
      { species: 'Clefable', ...plain, evs: { spe: 20 }, moves: ['Calm Mind'] },
      { species: 'Glaceon', nature: 'Serious', ability: 'Ice Body', evs: { hp: 1, spe }, moves: [move, 'Calm Mind'] },
    ], [
      { species: 'Whimsicott', nature: 'Serious', ability: 'Prankster', evs: { spe: 32 }, moves: ['Encore', 'Protect'] },
      { species: 'Snorlax', nature: 'Serious', ability: 'Thick Fat', evs: { hp: 1, spe: 32 }, moves: [early, 'Curse'] },
    ], move === 'Protect'
      ? [['move 1, move 1', 'move 2, move 1 1'], ['move 1, move 2', 'move 1 2, move 2']]
      : [['move 1, move 1 1', 'move 2, move 1'], ['move 1, move 2', 'move 1 2, move 2']]);
    assert(!other.at(1) && other.at(2));
    assert(target.at(0) && target.at(32));
  }
};
