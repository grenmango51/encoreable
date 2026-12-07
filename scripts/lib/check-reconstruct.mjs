/** Closed-sheet grading through the reconstruction CLI. Run on a workstation. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = new URL('../local-reconstruct.mjs', import.meta.url);
const infer = new URL('./inference/infer.mjs', import.meta.url);
const omitMove = process.env.ENCOREABLE_CHECK_OMIT_MOVE === '1';

if (omitMove) {
  // Simulate a reader omission after real playback, so the CLI verdict cannot
  // fail merely because it was impossible to replay an omitted choice.
  const module = `
    import { inferSpreads as solve } from ${JSON.stringify(infer.href)};
    export * from ${JSON.stringify(infer.href)};
    export async function inferSpreads(options) {
      const result = await solve(options);
      for (const team of [options.sets[1], result.sets[1]]) {
        team[0].moves = team[0].moves.filter(move => move !== 'Nasty Plot');
      }
      return result;
    }
  `;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      if (context.parentURL === cli.href && result.url === infer.href) {
        return { url: `data:text/javascript,${encodeURIComponent(module)}`, shortCircuit: true };
      }
      return result;
    },
  });
} else {
  test('the CLI separates an outside-cut spread loss and fails on a missing chosen move', async () => {
    const require = createRequire(import.meta.url);
    const { BattleStream, Teams, TeamValidator } = require('pokemon-showdown');
    const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
    const formatid = 'gen9championsvgc2026regmc';
    const mon = (species, ability, item = '', moves = ['Protect'], evs = { hp: 32, def: 32, spd: 2 }) =>
      ({ species, ability, item, moves, evs, nature: 'Serious', level: 50 });
    const speed = { hp: 32, spe: 32, atk: 2 };
    const bench = [mon('Pelipper', 'Keen Eye'), mon('Gengar', 'Cursed Body'),
      mon('Meowscarada', 'Overgrow'), mon('Garchomp', 'Rough Skin')];
    const teams = [
      [mon('Scizor', 'Technician', '', ['Swords Dance'], speed), mon('Torkoal', 'Shell Armor'), ...bench],
      [mon('Gholdengo', 'Good as Gold', 'Iron Ball', ['Nasty Plot'], speed), mon('Raichu', 'Static'), ...bench],
    ];
    for (const team of teams) assert.equal(TeamValidator.get(formatid).validateTeam(structuredClone(team)), null);
    const dir = mkdtempSync(path.join(tmpdir(), 'encoreable-reconstruct-check-'));
    try {
      const file = path.join(dir, 'outside-cut.log.json');
      const stream = new BattleStream({ keepAlive: true });
      const drain = (async () => { for await (const chunk of stream) { /* discard */ } })();
      try {
        await stream.write([
          `>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
          ...teams.map((team, i) => `>player p${i + 1} ${JSON.stringify({ name: `Player ${i + 1}`, team: Teams.pack(team) })}`),
          '>p1 team 1234', '>p2 team 1234', '>p1 move 1, move 1', '>p2 move 1, move 1', '>forcelose p2',
        ].join('\n'));
        const { battle } = stream;
        assert(battle.log.some(line => line.startsWith('|move|p2a: Gholdengo|Nasty Plot|')));
        writeFileSync(file, JSON.stringify({
          reconstructed: true, battleDate: '2026-12-07', inputLog: battle.inputLog,
          log: extractChannelMessages(battle.log.join('\n'), [-1])[-1],
        }));
      } finally {
        stream.destroy();
        await drain;
      }
      for (const missing of [false, true]) {
        const args = missing ? ['--import', import.meta.url] : [];
        const run = spawnSync(process.execPath, [...args, fileURLToPath(cli),
          '--from', file, '--rung', 's3', '--infer', 'p2', '--sheets', 'closed', '--threads', '1', '--dry-run'], {
          encoding: 'utf8', env: { ...process.env, ENCOREABLE_CHECK_OMIT_MOVE: missing ? '1' : '0' }, timeout: 120000,
        });
        const output = run.stdout + run.stderr;
        assert.ifError(run.error);
        assert.match(output, /MATCH\s+2 turns/);
        assert.match(output, /real set outside usage cut on item, spread excluded/);
        assert.doesNotMatch(output, /REAL SPREAD ELIMINATED/);
        if (missing) assert.match(output, /move\s+missing\s+Nasty Plot\s+truth Nasty Plot\s+WRONG/);
        else assert.doesNotMatch(output, /move\s+missing/);
        assert.equal(run.status, missing ? 1 : 0, output);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
