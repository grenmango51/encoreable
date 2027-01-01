// Random battles played again held to their own log, with the choices and dice they had. Under the spreads they
// were played with nothing may change, and under others all of it still has to come out.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { playFuzz, randomSpread, seedFor } from '../fuzz.mjs';
import { inTodaysLines } from '../older-logs.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { plantOf, plantRecipe } from '../replay-plants.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { playedAgain } from '../inference/what-if.mjs';

const require = createRequire(import.meta.url), { Dex, Teams } = require('pokemon-showdown'), { PRNG } = require('pokemon-showdown/dist/sim/prng.js');
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const natures = Dex.natures.all().map(x => x.name), SOFT = /^\|(?:tier|rated|rule|showteam|teampreview)\b/;
const linesOf = log => splitTurns(inTodaysLines(battleLines(extractChannelMessages(log.join('\n'), [0])[0]))).map((lines, turn) => (turn ? lines : lines.filter(line => !SOFT.test(line))));

export default async () => {
  for (const [id, why] of [
    ['gen9championsdoublesou:dev:15', 'an action that never shows comes after all that do'],
    ['gen3ou:dev:17', 'so does one whose user a switch of its own took out'],
    ['gen9championsbssregmd:dev:5', 'one that hurts itself in its confusion never names its move'],
    ['gen3ou:dev:186', 'nor does one that bides its time'],
    ['gen3ou:dev:145', 'who begins to focus first is a matter of Speed'],
    ['gen9championsou:dev:168', 'whether an Endeavor reaches its target goes by the HP of both'],
    ['gen9championsnationaldex:dev:162', 'and it can do as little as 1'],
    ['gen9championsnationaldex:dev:176', 'but a Disguise takes all of a hit'],
    ['gen9doublesou:dev:7', 'a count of Perish Song names no Perish Song'],
    ['gen9ou:dev:22', 'Poison Heal answers the poison'],
    ['gen9championsdoublesou:dev:22', 'a half that is marked stays on its side'],
    ['gen9championsdoublesou:dev:7', 'nor does it have anything to do with what a Leech Seed gives before'],
    ['gen9doublesou:dev:55', 'an ability that never shows comes after the hazards'],
    ['gen9ou:dev:120', 'a Healing Wish with nothing to heal says nothing'],
    ['gen9championsou:dev:55', 'an effect can raise nothing'],
    ['gen9championsou:dev:88', 'one that is revived has what its heal shows'],
    ['gen9championsnationaldex:dev:85', 'what an ability found on another names its own holder last'],
    ['gen3ou:dev:20', 'the leads are held too where there is no preview'],
  ]) {
    const [formatid, , n] = id.split(':'), name = `fuzz:${id}`, recipe = plantRecipe({ formatid, n: name, varied: true, cap: plantOf(name).cap });
    const { inputLog } = await playFuzz(recipe), { budget, cap } = trainingFor(formatid), rng = new PRNG(seedFor(BigInt(n), 77));
    const others = recipe.sides.map(team => team.map(set => ({ ...set, nature: rng.sample(natures), evs: randomSpread(rng, budget, cap) })));
    const again = (team, want, held) => playedAgain({ built: { inputLog, pins: { subs: {} } } }, team.map(x => Teams.pack(x)), want, 0, held);
    const want = linesOf((await again(recipe.sides, [], false)).log);
    for (const teams of [recipe.sides, others]) {
      const got = linesOf((await again(teams, want, true)).log).flat(), parts = got.findIndex((line, i) => line !== want.flat()[i]);
      assert(parts < 0 && got.length === want.flat().length, `${id}: ${why}. ${want.flat()[parts]} / ${got[parts]}`);
    }
  }
};
