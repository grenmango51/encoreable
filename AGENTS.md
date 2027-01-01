# Encoreable — agent guide

This is the only instruction file; `README.md` is for people. Nothing else in the repo is
documentation. A rule that code can check becomes a check, and a work list comes from a command's
output, not prose. Keep this file short: when you change what it describes, change it in the same
commit.

## What this is

An analysis board for competitive Pokémon. A recorded or replayed Showdown battle is restored at
any turn in the real Showdown UI and played forward for both sides, with the dice under control.
The part under active work is the **inference**: what a replay proves about hidden sets (Stat
Points, items, abilities, natures, moves). The simulator does the proving, never rules of ours.

The primary target is `[Gen 9 Champions] VGC 2026 Reg M-D`, doubles: `gen9championsvgc2026regmd`, Bo3
`gen9championsvgc2026regmdbo3`, from 2 December 2026. Reg M-C games (`gen9championsvgc2026regmc`)
stay in the recordings and the corpus; those played before that day ran on the numbers the
December balance patch changed, which no Showdown mod keeps. Replay analysis also targets Champions BSS Reg M-D
(`gen9championsbssregmd`), Champions OU (`gen9championsou`), Champions Doubles OU
(`gen9championsdoublesou`), Champions National Dex (`gen9championsnationaldex`),
Scarlet/Violet OU (`gen9ou`), Gen 9 National Dex (`gen9nationaldex`),
Gen 9 Doubles OU (`gen9doublesou`) and Gen 3 OU (`gen3ou`).
The additional formats use their standard ladders. A custom rules announcement
stops the reader before it applies the standard validator. Their bans change, so a
replay can be older than one: `formatWhenPlayed` lifts the ban on a species of the
preview (or of an entrance, where no preview names it), a Mega Evolution, a chosen move, an ability or item a line
shows (or the only ability a species has) or an item that made a weather, terrain or screen last longer, and a clause
that prints no line of its own where what a set shows breaks it. In Gen 3,
an order that needs a formerly legal silent item can include a pair
of voluntary switches, read by the two leaving the field. It follows the clauses the log itself lists, in the format's own name
(`gen9ou@@@+pokemon:roaringmoon`), which Showdown's validator and battles read. Nothing else is lifted.
`battleLines` brings an older log to today's header order and wording (`OLD_WORDING`), and leaves out
the silent lines that only some versions print and that tell nothing new (`UNTOLD`). `inTodaysLines` in
`scripts/lib/older-logs.mjs` does what needs the lines around one: it puts back what an effect announces today, and
brings what older versions printed at another time (an ability change, a stat item, the cost of Steel Beam, much of Gen 3)
to the place it has today. In Gen 3 a replacement request can publish the last move before
a delayed miss annotates it. The reader restores that tag and the search can revisit the
draw across the switch. A silent release restored to an older Gen 3 log
can trade places with a heal when Showdown prints both. In older Gen 9 singles
the simulator can resolve adjacent delayed attacks in the opposite order.
Both hits must match in full. Stat evidence stops before that turn. A final simulator log passes through unchanged, and a rule needs
a battle of the pinned Showdown as its test. Until November 2023 a published log stated the HP of both sides exactly: `channelOf` reads it as the omniscient view, and the printed maxima hold. From 26 April to 1 May 2026 every format rounded HP down as the Champions formats do, which the format's name then says (`hproundeddownmod`, a rule of ours for how the simulator prints). Before 1 October 2026 Safeguard could block a status on contact silently. The printing rule `silentguardmod` preserves that ambiguity. Other dated rules in `historical-printing.mjs` cover an unannounced ability activation, a second immunity and the timing of an immunity hint. A silent activation alone proves no ability. Gen 3 games from before May 2021 went through the end of a turn effect by effect instead of Pokémon by Pokémon, and Champions games from before 2 December 2026 ran on other numbers: no Showdown we have plays either, so the history leaves them out. Compare such a name with `baseFormat`. The replay entry
points and the order of starting guesses are in `scripts/lib/formats.mjs`. When its own snapshot is unavailable, Champions Doubles OU tries
Champions VGC doubles guesses under the Doubles OU validator.
Random battles and Gen 9 VGC are out of scope.

## Every session

- `git pull` first. Work on `main` or a short branch merged into it, and push what you finish:
  the owner works from several devices.
- Node 22.18+ (`C:\Program Files\nodejs` on the Windows laptop), then `npm install` once.
  After a pin change use `npm ci`. Move the old `runtime/` aside, reprovision with
  `node scripts/provision-local-server.mjs`, and copy its logs back.
- For heavy compute use the Aalto cluster: `aq help encoreable` lists the launchers.

## Hard rules

1. **Showdown's simulator is the only source of mechanics.** Never write damage, accuracy, speed,
   turn-order or status logic, and never modify the simulator. Change only its `config/`, through
   `scripts/provision-local-server.mjs`.
2. **Never remove a possibility the replay allows.** A spread or set that could have produced the
   log stays. In a supported Champions VGC player's closed-sheet view, unshown items and
   abilities must have at least 1% species usage where pre-battle data exists. A line a shortcut
   cannot read is set aside, never trusted, and a search that ran out of budget proves nothing.
3. **One hook per mechanism, never one per move.** A fix that names a move is the wrong fix.
4. **`recordings/local/` cannot be regenerated.** Never delete or rewrite a file there, or a saved
   replay (its owner can take it down). The CLI and the extension give a different
   reconstruction of the same replay a numbered name if the first is taken.
5. **Showdown is pinned** in `package.json` to an upstream commit, and kept close to upstream's
   latest: public replays are played on it. Before upgrading, diff the internal call sites listed
   in the archive's `engineering.md` §6.5, and `data/abilities.ts`, `items.ts` and `conditions.ts`.
   After upgrading, run **Done means** with the full score tier, plus `npm run reconstruct --
   --all` at `--rung s2` and `--rung s3`. A battle that plays differently under the new pin goes
   into the new baseline with the upstream change that explains it. A weekly job on the home
   server (`~/projects/encoreable-auto/upgrade.sh`, `encoreable-upgrade.timer`, Mondays 03:00)
   moves the pin on an `upgrade/showdown-<sha>` branch, grades it on the workstations, and merges
   it only when nothing got worse. An unmerged `upgrade/showdown-*` branch is one that did not
   pass: its report is `~/projects/encoreable-auto/reports/` on the home server, and finishing it
   comes before other work.
6. **Not built, on purpose:** move advice, an evaluation function, an opponent bot, a battle UI of
   our own (the native client is the UI). Ask before anything close to these.

## Done means

- `npm run check` passes, and `npm run replay` still reproduces exactly.
- A change to inference, reconstruction or the order reader: `npm run score` (the quick slice) and
  `npm run catalog -- --regress` (15 entries, about 3 minutes on 8 threads) pass while you work.
  Before merging, the full tier passes on the Aalto cluster (`score.sh`);
  `score.sh <ref> fast` is the check between, and several changes share one full run.
  Every tier grades closed team sheets too (the battles `benchmark.js` marks `closed`, from each
  player's screen; the quick slice one case of them). Closed views keep every revealed item and
  ability and try unshown ones with at least 1% species usage, or all legal ones when usage is
  unavailable. Where a complete rebuild needed rarer equipment on a Pokémon that took the field,
  that stays possible too. The VGC usage cut stays within VGC. For the additional formats the prior orders guesses only and
  never removes sets. A snapshot from another format supplies no usage for equipment its validator
  disallows or whose historical legality is unknown. A battle uses only snapshots for months
  that ended before it started, preferring its regulation. In the additional formats one older than
  every snapshot still takes its starting guesses from there. Undated battles keep all legal
  equipment. Synthetic graded battles use fixed dates. In those player views a proved empty
  starting slot is revealed equipment. Items seen under unresolved Illusion, including an
  empty slot, remain candidates for each possible origin until the log settles it. An
  unresolved item change carries through switches. For the additional formats, a move shown
  under an unsettled disguise is offered to both candidate sets where legal. It cannot
  be required on both. With several possible Illusion users the search
  tries a set covering the moves of the whole stay, leaving their
  ownership open. Illusion in preview allows a complete
  closed player reading only if every entrance is settled, with the simulator's
  full move pools for all possible formes and no forced disguise. In EV formats
  a public replacement can settle the actor back to its entrance. A revealed
  Illusion user cannot switch in for itself. A swap clears that evidence.
  A powered move under an unresolved disguise suggests crystals and moves
  on either possible user without requiring them on either. Unresolved
  stays, duplicate names and swaps on that side leave the stat reading open.
  A possible disguise still skips the EV equipment refuter.
  Completed EV damage and order tables can require a common starting item
  across hits, HP maxima and Speeds. An open EV panel reuses its fixed set
  of slider values and compatible nature profiles until it closes.
  The reader groups inputs that permit the same partner values, including
  the bands for an announced highest stat, and keeps one HP input across hits.
  Spectators and players trace an item used on receipt back to its donor. A complete
  closed player rebuild and each range witness have eligible equipment for every slot and
  pass Showdown's Item Clause.
  The final reading unions each hit's damage and each speed across the candidates.
  A pair of Attack, Special Attack or Speed investments must survive together
  under at least one equipment class for that nature. The same holds for
  one of those investments with the HP and defence key. An unresolved
  dry answer drops its dependent proof, widening its HP change or leaving a stat write unmapped
  as needed. The grade counts real sets
  outside the cut separately, including when their spreads are dropped, and so the dropped
  spreads of their teammates: that real team is outside the cut. Reconstruction uses the
  same classification. Losing an in-cut spread under its real nature, or misreading a revealed
  item, ability or chosen move, fails both checks. The score counts each as REMOVED. After
  changing that, run the closed cases with `--verify hidden`. Best-of-set combinations use a
  sibling's ranges only if its saved usage candidates cover the published team's equipment.
  A score run fails on any removed possibility, any crash, any case whose result got worse,
  any Pokémon left with more spreads than the baseline (`scripts/fixtures/score-baseline.json`),
  any case breaking more of the proofs it was handed than the baseline (a turn the evidence
  called exact that the simulator plays otherwise: a bug even when the case passes),
  any case costing more than twice its baseline's simulator events (and 3 million more), any
  one of its five tests or any one format costing a tenth more, and in a full run any baseline case missing or playing
  another battle. `--accept` refuses crashes, missing shares and uncommitted checkouts. Time is
  what costs, and events are time counted alike on every machine: a probe or a pass can grow a
  hundredfold inside and still count one, so never trade events for fewer probes unmeasured.
  Score also times inference alone (`inferenceMs`) and reports each view's tail and counts
  over 60, 180 and 300 seconds. These measurements do not affect the grade.
  When a full run improves on it, or is worse on purpose (a soundness fix keeps more spreads),
  accept it (`npm run score -- --tier full --accept`, or `--merge` the saved run with `--accept`) in
  the same commit, so the diff shows what moved. After a batch of such changes, run the full
  catalog on the workstations too.
- An extension change, or any change in `scripts/lib/inference/` (the extension bundles it):
  `npm run extension -- --check`.
- Anything visible: open it and look. A passing script is not proof the board looks right.

## Commands

| Command | What it does |
|---|---|
| `npm run check` | Checks the loopback binding, format loading, queued action kinds, damage-star cutoffs, the oracle's reviewed Showdown request and parser sources, and the oracle's item swaps, custom rules, reference-shaped names and node-512 preview regressions. Rebuilds a public replay of each additional format with both sides hidden (`scripts/fixtures/replay-examples.js`). `node scripts/lib/check-formats.mjs --players` also grades both player views of the rebuilt teams. Checks that an unshown move category and an ambiguous lead's switch order keep the real spreads. |
| `npm run replay` | The determinism proof: play the fixture (or `--from <log.json>`), re-simulate, diff, and render a replay page. Showdown serializes choices before the round-trip comparison. Any failed check exits nonzero. `--force` with `--at` and `--seed` replays with named dice forced, checking the accepted prefix when a continuation is rejected |
| `npm run live -- --at <turn>` | Restore a recording at a turn, playable from both sides in two windows |
| `npm run battle` | Record a new battle in two windows |
| `npm run reconstruct` | Rebuild an input log from a saved replay with `--from <replay>`. The additional formats infer both sides by default. Supply `--teams <key> --infer p1\|p2\|both`, or `--p1 <export.txt>` and/or `--p2 <export.txt>` for explicit sides (the missing one is inferred), with `--sheets closed` to withhold the sheet and `--certify`/`--outside` to test range ends. `--all --rung s1\|s2\|s3` runs over `recordings/local/`. `--saved` runs over the owner's saved games |
| `npm run catalog` | Every effect Reg M-D allows, put through small battles: what it reveals and whether the inference uses it. The full pool takes about 14 hours on 15 threads (2026-11-24); unchanged effects reuse `.cache/catalog/`, where the reports `evidence-open-sheets.md` and `evidence-closed-sheets.md` are written. Also `--regress`, `--fuzz <n> --seed <s>`, `--dump`, `--check` |
| `npm run score` | The grade: every battle in `scripts/fixtures/benchmark.js` (recordings, generated battles and mimic battles) inferred from three views - p2 from p1's screen, p1 from p2's, both from a spectator's - and the battles marked `closed` also from each player's screen with no sheet (`p2@p1/closed`, `p1@p2/closed`: in the fast and full tiers, and one such case in the quick slice), with the closed battles from a spectator's screen and generated battles of the eight formats outside VGC in the full tier, and checked against the answers it was played with: real spreads kept (with no sheet, the whole real set: nature, ability, an item or ability read off the log, and every move the log showed it choose), the result, spreads left, where the real spread ranks by usage, work. Then compared with the baseline as five tests with a verdict each: open or closed sheets with one or neither side known, and the other formats (`--test <name>` runs some, and `--accept` wants each test it makes worse named with `--replace`). `--tier quick\|fast\|full` (fast: every battle from both players' views, about 10 minutes on all workstations - run it while you work; the full tier before merging), `--timings <run.json>` (longest cases first; `score.sh` passes the last full run), `--queue <dir>`, the cases run by the shared queue of the Aalto workstations, which `score.sh` there uses (`--submit-only`, then `--collect runs/<id>`), `--only`, `--views`, `--merge`, `--accept`, `--budget <n>`, every search limit n times as wide, which is never a baseline, `--certify <n>`, rebuilding one case in n one Stat Point outside every kept range, `--trace`, every step of a case's search, `--census`, a run's work counted by kind and its biggest hits (with `--merge` for a saved run: look there first for work that produced nothing or a shortcut that keeps declining), and `--mimic-dir <dir>[,<dir>...]`, every game in those folders or frozen open-sheet `.jsonl` / `.jsonl.gz` bundles instead of the benchmark: a sweep, compared with nothing, where `--log <file>` keeps each record as it ends and a run started again goes on from it. The full tier is about 40 minutes over the workstations (2026-12-22), nearly all of it closed cases: its slowest took 28 minutes. A search in which every start gives up runs them all again four times wider, each start begun ahead on a thread left idle |
| `npm run false` | Audit spread links on the quick slice. `--joint-samples <first>[:<count>]` samples whole teams in open-sheet views, with a uniform component fallback after 10,000 rejected proposals. It replays rebuilt witnesses, proves verdicts by bounded simulator search, and appends JSONL with `--out` (shard and resume supported). `--sample-report <files>` pools matching audit revisions, simulator fingerprints, preview modes and verifier settings and prints a bound among resolved samples. `--oracle` proves short fixtures, `--audit` widens their panels, `--sheets closed` tries legal alternatives to the hidden sets from each player's view. Select one field with `--field nature` (also `item`, `ability`, `corner`, `move`). `--candidate-limit <n>` bounds alternatives per view, keeping the planted control. For fixtures and mimic battles, `--draw-limit <n>` sets the draw budget and `--node-limit <n>` retries unresolved candidates over choices and dice. Add `--item-pairs <n>` to test up to n distinct legal pairs of unshown items per view instead, plus the planted control. It tries swaps first and grades only whole teams inside the usage cut for those pairs. `--fuzz <first-last>` hunts seeded battles for new fixtures, and `--rebuild` also searches dice for the original pair probes. After a late module load, the oracle reports the module and count, fails the run, publishes no new exclusion, and marks every later row while leaving earlier rows unmarked and valid. Fuzz resume reruns older audit revisions. `ENCOREABLE_VERIFY_ORACLE=1` compares the snapshot search with replay from the start and exits 2 for incomplete parity when no check failed. `ENCOREABLE_VERIFY_CHOICES=1` checks each side's accepted choices before Showdown commits the turn and samples compound orders through the next request (`ENCOREABLE_VERIFY_CHOICES_LIMIT` caps trials per request). Not part of the grade |
| `npm run crawl` | Replays of every format read here (Reg M-D and Reg M-C first) from Showdown's replay server into daily gzipped bundles (`--out`, default `.cache/crawl/`), and the live server's version over time. `--usage <YYYY-MM>` rewrites `usage-spreads.json` from Smogon's stats. `--usage-equipment <YYYY-MM>[,<YYYY-MM>...]` updates `usage-equipment.json`. `--pick <n> --day <date>` copies Reg M-D Bo3 games into `recordings/showdown/others-open/` for mimic battles, or with `--to <dir>` into a sweep folder (`--all-games` keeps games 2 and 3, repeated teams and short games too, `--format` reads Bo1, `--skip <dir>` leaves out games already picked). The corpus is `~/projects/encoreable-corpus/` on the Aalto home, crawled daily from the home server (`~/projects/encoreable-auto/crawl.sh`, `encoreable-crawl.timer`) |
| `npm run mutate` | Planted bugs: one mechanical change at a time to the elimination code (`evidence`, `knowledge`, `speed`, `infer`), screened by the quick slice, then hunted on fuzz battles beyond the benchmark (`--hunt <id> --seeds a-b`). A battle that catches one the benchmark missed joins `benchmark.js`, named with it; nothing else comes out of it. Run after a batch of engine changes on the workstations. Generate a screen with `node scripts/local-mutate.mjs --queue-units --sample <n> --seed <s>`, submit its lines with `audit.sh` on the same commit, then report it with `--merge-queue <run-dir>`. The run includes an unmutated control. Mutants count only when that control passes and the sample manifest matches. For hunts, put `node scripts/local-mutate.mjs --queue-hunt --hunt <id> --seeds <a-b>` in an audit units file. On 2026-11-01 the quick slice caught 31% of 270; most of the rest change nothing |
| `npm run website` | Build the standalone Showdown room into `website/dist/`. The site and extension share the same simulator worker, replay reader and backup format. |
| `npm run extension` | Build the Chrome extension into `extension/dist/`. `--check` proves it against the Node reference in a throwaway Chrome |
| `npm run serve`, `npm run stop` | The static client host on its own; kill the servers |

Every flag is in the usage comment at the top of `scripts/local-<command>.mjs`. Each rung
withholds more than the last: S1 the choices, S2 also the seed, S3 also the opponent's exact HP. A
saved replay is always S4.

## Where things are

| Path | What |
|---|---|
| `scripts/local-<name>.mjs` | One per command, with a `package.json` script and a root `<name>.bat` |
| `scripts/lib/` | Shared Node machinery. `reconstruct.mjs` rebuilds a battle. `replay-source.mjs` reads any source, and its `setsFromLog` reads a replay with no sheet. `replay-teams.mjs` matches supplied teams and makes legal guesses for closed replays. `protocol.mjs` is the one log filter and diff. `rng-control.mjs` and `truncate.mjs` are the dice and the cut. `fuzz.mjs` plays a fuzz battle from its number; `mimic.mjs` plays a real game again with planted Stat Points, making each real choice while it is legal. `speculate.mjs` runs the starts a search that gives up runs next on threads to spare, taken in order only if needed |
| `scripts/lib/replay-cases/` | Small battles the search has to solve, a file per topic, run by `npm run check` or alone with `node scripts/lib/replay-cases.mjs <topic>`. A new test of the search goes here, not into `check-formats.mjs` |
| `scripts/lib/inference/` | `infer.mjs`: rounds of guess, rebuild, evidence; with open sheets or one side guessed, a round that stops on an HP figure reads on past lines that differ only in HP, which steers the next guess and never narrows anything. `knowledge.mjs`: what is still possible. `evidence.mjs`: the simulator hooked at every hit, HP change and item check; a later pass of the same input on narrower knowledge replays the first pass's recorded trace instead of simulating again. Dry probes of stored-stat writes restore off-field recipients too. `replay-search.mjs` tries legal whole teams for closed replays outside VGC. Its trials seed a branch and never eliminate a set. The census distinguishes unresolved natures from unmapped writes. Each shortcut (`ENCOREABLE_VERIFY_TRACE`, `_ROWS`, and `_TARGETS` in `reconstruct.mjs`) also runs the slow way under its switch and throws on any difference: run the fast tier with all three after changing one. A nature pass is shared by the natures that give the same on every stat it read (`ENCOREABLE_VERIFY_NATURES` reads each one and compares). `ENCOREABLE_VERIFY_HIDDEN` (`npm run score -- --verify hidden`) checks each hit's rows under every single hidden item and ability lie within the union, and `ENCOREABLE_HIDDEN_DEBUG` tells on stderr which questions an unshown one bore on and, with a grader's truth, where a pass first lost a real spread. `speed.mjs`: order, read from every speed sort. `usage.mjs`: what people run, which orders what survives and is where a search starts. `census.mjs`: the work an inference did, counted by kind, kept in every score record. `joints.mjs`: damage stars share a partner's attack and Speed support across equivalent keys, then check every key when projecting it back. A pair is searched as each side's key classes against the other side's row profiles, since a class meets its partner only through that profile. A Pokémon whose spread is known joins pairs and stars as that one spread, through a copy nothing writes to |
| `scripts/server/` | Runs inside the Showdown server: CommonJS, copied into `runtime/config/`. `rng-command.js` is the one RNG interceptor |
| `scripts/client/` | Browser scripts served over HTTP |
| `scripts/fixtures/` | CommonJS. `teams.js` holds the owner's teams as export text; `catalog.js` holds the catalog's cast and hand-set battles; `benchmark.js` the battles `npm run score` grades. `score-baseline.json` is written by `npm run score -- --accept`, and `usage-spreads.json` by `npm run crawl -- --usage`, never by hand. `usage-formats.json` holds starting guesses from `npm run crawl -- --usage-formats <YYYY-MM> --formats <ids>` |
| `extension/src/champions/` | Local English gameplay and team-card reader in the site and extension. One frame at a time in the OCR worker. The simulator tests legal interpretations, with a round trip before saving. A video simulation keeps assumptions separate from replay proofs. Check with `npm run extension -- --check champions`. `npm run champions` checks names in the catalog pool. Pass `-- <catalog records.json> --json` to join simulator evidence with the pinned English message vocabulary. |
| `extension/` | `src/` is bundled for Chrome (a new entry point goes in `ENTRIES` in `scripts/local-extension.mjs`). `recordings.js` also opens replay links through the shared format reader. The tree exports versioned .encoreable.json backups including undo history. File imports create independent analyses. Replay loading owns a cancellable worker. `team-editor.js` uses Showdown’s Teambuilder in one battle room for both players. A separate worker verifies original history, then replays branch choices and dice. Apply edits the active line in place. `workspace.js` saves inference, branches and undo history in IndexedDB. The vertical tree shows shared turns once. The + before a turn forks at that decision, keeping the source intact. The pencil renames a branch in place. `ev-editor.js` uses native Teambuilder forms for EV formats inside `text-editor.js`, which also handles team import and export. Browser imports reject logs containing executable scripts. Linked suggestions require a completed conditional exclusion and a replaying replacement. Replays use the same bundled usage spreads to order guesses as the scorer, including when pinning. An open-sheet pin can reuse the previous play to choose guesses, but needs a complete rebuild with the requested spread. Stat-only edits first try the evidence reader’s rolls with the other sets fixed. If replacing an unseen teammate shifts the dice, first try to reproduce the branch’s exact HP, then the public history. `src/node/` holds browser stand-ins for Node built-ins. `check/` holds Node checks named in `CHECKS` |
| `recordings/local/{scripted,branched,self-play,probes}/` | Battles our server ran, with full input logs: the ground truth. `npm run replay` files new ones; probes are filed by hand |
| `recordings/showdown/{mine,others}-{open,closed}/`, `full-sheets/` | Replays from play.pokemonshowdown.com, as the downloaded `.html` or the link's `.json`. *open*: the replay has `\|showteam\|`. *mine*: the owner played. *full-sheets*: both complete sheets are known |
| `recordings/reconstructed/` | Input logs written by `npm run reconstruct` |
| `.github/workflows/extension.yml` | GitHub Actions on every push to `main`: one score case, the packed extension loaded in Chrome, then the `extension-latest` release. It does not run the checks in **Done means** |
| `recordings/video/`, `replays/`, `runtime/`, `vendor/`, `extension/dist/`, `.cache/<command>/` | Gitignored: generated or too big. Never hand-edited |

A damage star at its work cap keeps completed focal proofs, including flat values ruled out
for an individual key group, and completed reverse scans of individual partners. It applies
them after the ordinary sweep, focal proofs first, charging visits and table writes to the
key budget the sweep left unused.

At a critical hit absent from the replay, a non-critical damage probe can read the replay's
HP line only when no other die besides the damage roll enters the answer.

After an open-sheet rebuild, a bounded projection joins two Pokémon with damage rows that read
the same stat of a third, when a hit, a Speed rule or both join the two. The projection uses one
shared stat value for both rows and intersects only completed support. The third keeps only the
values of that stat some completion reads.

A team solver (`projectTeamConsistency`) then takes every surviving damage link, Speed rule and
keyed pair tie of a component together. It removes a value only when arc consistency or an
exhaustive search proves no consistent team; a capped query proves nothing, and Pokémon with
unresolved natures stay out of it. A capped set of values is asked again in halves. All its work
is charged, witness sweeps to the search budget and building tuples and tables to a setup budget
of its own, and the census names the cap that stopped a component.

A pair search also keeps each key group's own pairs of flat values. Where they leave out a pair
the whole support keeps and the key's room fits, they become a keyed pair tie: a table per key,
held under `KEYED` in a ties object, so code that copies ties by name drops it and keeps more.
Scans only those ties need spend work of their own, and stop the ties, not the search.

In the additional formats, a callback that reproduces a move-slot change
can show whether the acquired move survives a switch. It stays out of
the original moves. A wildcard preview can try other legal formes before
the first entrance. Prefer guesses whose gender still matches the
preview after validation. Guessed moves can be dropped to pass a team rule.
Different opening announcements can suggest an order for the leads.
When a third lead announces first after a trial change, try moving it too.
When two replacements change the field in succession, the second
announcement can be missing if the trial ran that effect first.
The search goes through up to five orders (`ORDERS`), each on from the longest
reproduced prefix. When our team and their preview are known, or for EV
doubles, try common sets first. Otherwise start by following edits through
earlier hits. A blocked status can still produce an announcement. If the recording
lacks that line, try the other outcome of the secondary draw. A rule that refuses one
says so in a message, which shows that the draw came up.
When an HP figure still differs, the search can try nearby simulator maxima.
When fitting a sequence of recoveries, try changing the HP IV and
investment together for maxima neither change reaches alone. A changed
announcement can trigger an earlier redraw. A failed trial with identical packed teams and
input pins can guide another edit. A retry from the longest match can change
both participants in consecutive HP lines or repair a refused choice and an
earlier hit together, including a different ability on the other participant.
A Speed edit can also require a second change to preserve a previous
order. A forme change can separate natures tied on entry, so the
search tries each even at the same initial Speed. At a different order the search can pair a change of
item, guided by Showdown's Speed reads, with another Pokémon's investment
or an earlier order. A repair of the earlier order tries to keep the
other stats used in hits matched before the item changed. If restoring that order disturbs a hit, refit
it with the new item and Speeds. When resuming a trial after team selection, a refused choice
points back to the original preview slot. If the simulator did not offer the observed move,
the search also tries another item and a shorter legal move list with
the optional guesses removed. When the refusal names another move,
try removing a guess that let a foe disable the recorded choice.
A guessed move that acts too early can
give way to a lower-priority alternative from the species' move pool.
A move stopped before execution can need both a different priority
and the removal of an item that locked its user to a previous choice.
For a field announcement in either log the search can revisit
the item Showdown checked earlier and refit the holder's hit under that item.
In EV formats it tries items checked on the fewest holders first and
can repair the last turns before trying another starting team. An HP
line naming an earlier teammate can trigger the same repair, trying both
participants' investments and preserving later rolls after a changed hit.
When one HP line names the next recipient, the search can refit an
earlier hit on the first holder, including across opposing sides.
For a larger difference in HP, a private trial of the hit can suggest a
maximum and another investment together, including a different HP IV.
A private trial after a shared HP change may try a different defence
at the same maximum, starting from the simulator's HP. A one-stat IV
change keeps the other IVs the validator supplied for the team.
On a hit after a switch, try changing the recipient's investment before
its item. If the proposed spread disturbs a hit by a different attacker,
the repair can change both spreads and replay both hits.
If an ability changes earlier hits, try changing the attack stats
Showdown read on two teammates, preferring rolls that restore the earlier HP.
A teammate whose hit no longer fits can also drop a guessed item.
The next loss after a direct hit can need different rolls for the
first recipient and a new investment for the second.
A different knockout can change the lines that follow that hit.
For a recovery by a move, private trials can run the same callback
used for evidence on the recipient after its earlier hit.
For repeated recoveries, try the same spread with the earlier damage
rolls that led to that HP. When two recipients share an attacker,
try its investment with earlier rolls for both. Recalculate entry
hazards and delayed heals in Showdown under the trial state. A
change to a recovery can also need a new spread on the other side.
These guesses only propose teams and dice for a fresh replay.
Where no fraction fits a named effect but it changed HP by the same
amount at every maximum tried, the search uses that amount to order
new guesses. A trial can also reuse the size of an
unlabelled HP change with the rolls that reached its starting HP.
When the same recipient takes another hit or recovers in that turn,
private trials can also use earlier rolls on spread targets. Those
rows cannot narrow ranges. When a move calls another move,
the search can try its index in the array Showdown sampled. A locked
continuation still needs a choice in the replay. Its release gives
no further evidence about starting move slots. A choice refused over a
lock, or a move only one log shows as locked, redraws how long the lock lasts.
A move's BasePower handler runs inside each guarded EV damage row.
An unmodelled stat, HP read or extra draw still discards that hit.
An EV damage reading can reuse a successful accuracy check
on one target. A draw inside an accuracy handler stays unresolved.
An unannounced fractional priority can still be read when the
only return of a value needs a publicly announced item consumption.
The dry priority call refuses that consumption.
A public item consumption can supply an
HP reading through Showdown's Eat callback if the holder, effect and
single change agree and no unresolved input affects the answer.
A publicly started status can carry a constant initial counter through
consecutive HP changes when every dry callback writes the same next
value and Showdown reproduces the full line. A gap drops the counter.
A direct hit without a damage roll or an unknown stat read can
constrain the recipient's maximum. Use the simulator's returned amounts
under all relevant equipment and check both HP displays. An extra PP
charge during preparation can read the attacker's slot. Any other
unresolved slot read still drops the proof. No log shows a happiness either: a guess
takes the one that gives its moves the most power, and a hit by a hidden set that
goes by it narrows nothing.
For an exact hit on a supplied team, try the opposing attacker's
investment with one compatible roll for each earlier hit on the
same stat. A repeated action in consecutive turns can suggest the same
repair under a guessed maximum when both parties are hidden.
When the same move on the same target prints a different animation,
try each stat Showdown read preparing it, including the target’s.
An earlier hit may then need investment in place of a guessed item.
A changed stat announcement can suggest lowering a second
investment. Even a trial hit that knocks out the recipient can
suggest an edit for a nonlethal hit.
When the first of two hits already matches,
try adjusting a stat Showdown read on the second target first.
When the earlier hit no longer matches, the search can try another roll
or change the earlier attacker's investment and item together. These
trials never narrow the evidence. A repair that reaches later turns can
use up to one more start's worth of trials.
On simultaneous switches the outgoing Pokémon of a supplied team gives
a fixed Speed for the opposite side to fit. The search tries changes to the Pokémon occupying
those positions when Showdown asked for the choices, including an HP
change to preserve a previous hit. A change to both outgoing investments
can require adjusting a third actor to keep an earlier order.
When a later replacement identifies a disguised
actor, the trial edits follow that identity back to the earlier lines.
With no replacement an entrance can still have been the Illusion user. The search
reads one that way where a stop names it, or once the plain reading has run out
(`searchReadings`), and goes on from whichever reading got furthest. Nothing changes HP
on the bench unseen, so a Pokémon that comes back with other HP than it left with asks
for such a reading from the start (`steadyReading`). Such a reading
rebuilds the battle and settles nothing: every spread stays open.
At a hit it can try an item with a different investment in a stat
Showdown read. It can fit a new Speed investment to the earlier hits
and try investments giving both actors the same action Speed. If an
earlier tie disappears, later turns can reuse the old rolls at new indices.
A missing announcement between actions can
also lead to another face of an earlier draw in the simulator's trace.
When an HP display is close the search can also revisit rolls on earlier
hits to the same recipient, including before a switch.
Only a fresh simulation can supply a witness.
In Champions the search can vary the nature and investment of the holder of
a wrong HP display against its earlier hits.
It can also ask the VGC inference rounds for
investments under guessed equipment and, in spectator views, guessed natures.
Only the proposed spreads and dice go to the validator and replay. No
conditional ranges are kept.
Reg M-D spectators with both teams hidden and no possible disguise also
try legal whole teams before the closed search. A player's view with one
hidden team tries the likeliest equipment first, then a few whole teams,
then takes turns between the search over equipment and the rest of the whole
teams. A complete replay seeds the same equipment and spread reading.
Otherwise the original priority pools remain available.

An edit can explain one line and undo an earlier one. The search then mends the
earlier line from the edited team before it drops the edit. It follows such
edits in a chain, which is how every start begins. A missed hit, drain or recoil
shows by how much one stat of the attacker or the target is off, by the
simulator's own stat formula. The two stats are the ones Showdown read for that
hit; a transformed Pokémon's, its Speed too, are changed on the one it copied. A
Substitute prints no HP, but whether it held or broke tells which way the hit was
off, and a hit too small to move the percentage was at most half a point. The
chain moves that stat within the range the sixteen rolls allow, goes to the hit the edit
undoes, and mends that one with a stat it has not moved that way yet. Each step
holds every other stat a move uses at its value, under another nature if the
budget needs it and with any value of the moved stat the hit allows, with only IVs the validator takes. Where two hits want one stat
moved both ways, or one is already at the end of its range, the chain tries the
items Showdown consulted there. Showdown's own damage for that hit, all with the
same dice, says which of them move it the right way (`itemWeights`), and only
those get a trial, the nearest first. One that overshoots, or undoes an earlier
hit, is kept for the stats to bring back. A knockout is told from another
by how far it went past zero. A hit a Focus Sash, a Sturdy or an Endure held at 1 HP
counts as the knockout it would have been (`heldHit`), where the replay shows what held it or that Pokémon can have
nothing else. A confused Pokémon that hurts itself deals and
takes a hit. Another type of Hidden Power comes with the nearest IVs that leave
the stats already read alone. Where an edit leaves two actions in the wrong order, it tries
another Speed for either; where that puts other pairs wrong, it learns each pair
from the trial that got it wrong and gives all of them Speeds that fit together.
Two that moved in either order share one Speed. An order is mended this way before
any item is tried for it. Two that are replaced go by the Speeds of those that left,
and two that move by those Showdown last sorted them by, after a Mega Evolution too.
Where new Speeds for both undo an earlier hit, one of them moves alone.
If the order of two effects makes an earlier hit differ, refit the hits at the new Speeds. An item or an
ability that turns a wrong line into a wrong order is followed the same way. Where a
choice nothing showed only moves a wrong order one line on, the Speeds are fitted from
the trial before that choice as well. A Pokémon dragged out or knocked out before it acted
had chosen a move that comes later than those it is known by, by the priorities Showdown
gave the moves still available in that request (`tryLater`), or an attack where a Sucker Punch or an Upper Hand hit it (`tryAttacks`). One that sleep,
a flinch or its own confusion stopped can have chosen a move of any priority: one of each finds its place (`tryStopped`).
A flinch no move explains asks for an item or an ability that causes one (`flinches`). A boost
that goes to the best stat names it: the spread then has to make that one the best
(`tryBest`). A cure of the whole team prints in the order of the party, which tells how the
team stood when the battle began (`curedInOrder`). So do the hits of a Gen 3 Beat Up, which are as strong
as each member's base Attack, one never sent out included (`beatUpOrder`, which only orders guesses): a critical hit is
scaled first, a knockout says only the least it did, and a hit counts by how exactly its percentage tells it. Where no Speeds give the order shown, an ability that only the guess gave
someone in it (Unburden) goes first, and then either one, or a third that an earlier order ties them to, tries an item Showdown lets
change its Speed, with new Speeds for all and the hits before fitted again (`tryPacers`).

A line that is not about HP can still rule a guess out. What an ability tells of the foes' moves names one of them or
says that none is stronger, so a guess it would have told of goes (`tryForeseen`), a berry that did or did not confuse limits the nature (`tryTaste`), sun or rain that changes a
Hidden Power tells its type, and the places a spread move reached tell who was immune. A switch that Showdown refuses in the
trial suspects the ability of whoever stands there, and a Pokémon in disguise is known by its own name in the trial's lines
as well. A forme that changes on the way out, a cure and what an ability raised belong to the switch. A move a refusal names (`|cant|`) is the first one tried for
that choice.

How far off an amount is counts only against a line with the same cause: what a Rocky
Helmet left is no nearer to what recoil should have. HP that two Pokémon share out
is printed out of both maxima, so the two lines say how many times one is the other.
Recoil off a knockout, like a drain, is a share of the HP the target had left.

Outside VGC a search that no order gets further starts over (`FRESH_STARTS`), by turns
from the other opening and from other dice, before it tries more teams from where it stopped:
every order goes on from the spreads and equipment the first hits suggested, and those
hang on where it began and on the dice. In EV formats, if another seed stops on exactly the same pair of
lines without a comparable amount, go straight to the wider search.
A refused choice still gets every seed.

An amount that follows from the maximum HP alone first tries the maxima that can
print the most of the percentages shown. What share of a maximum an effect moves,
or a heal by the Pokémon's own move, is read off the trials' own logs. HP that one Pokémon gave another, or that two
shared out, follows from either maximum. So does a drain or a recoil once the hit
itself is right: a few maxima for each side are tried, each with the defences its
hits used moved the other way. A heal a point off in a percentage can
also come from the hit before it, and a maximum can move again while its heal
comes closer. A heal that goes by another Pokémon's stat (Strength Sap) moves that stat.

The census counts spread fitting separately from simulator events. It reports
annealing steps, constraint scores, roll and HP path queries, and how often
the final chase reduces the number of constraints left wrong.
For a single edit the score of a constraint whose stat inputs stay
the same can be reused. `ENCOREABLE_VERIFY_FITS` scores it again.
Where the first few steps of a chain do not mend a hit, and before any of them once
every order has run out, the search solves all hits so far at once (`hit-fit.mjs`). One more play of the trial says which two stats Showdown read for
each hit. Damage goes by the first over the second, so spreads under which every
hit can take what its line shows are found without a trial for each. A hit deals one of sixteen amounts and none between them, so
a spread counts by how many of them fit, cut to whole numbers the way Showdown cut this one (`amountsOf`). Every HP
printed between two hits narrows what both took, and a drain or a recoil is the same
hit shown out of another maximum: only rolls of that hit that print both lines count. Under each maximum only some whole numbers of HP print every line between two hits, so what
a hit can have taken is worked out again for each maximum a spread gives. Each hit can fit by itself where no HP goes through all of them, so the solver follows every whole number from hit to hit (`readHits` gives the `chains`) and counts where none gets to the next line. The solver goes straight from one maximum that prints the most lines to another, also for a Pokémon no hit names, and works a maximum out by the forme that has it in battle (`bodyOf`: a Terapagos has more HP as soon as it enters). The share of a maximum an effect takes is the one
Showdown asked for before it cut it to a whole number, and Toxic takes a sixteenth that is cut first a number of times; what Leech Seed or a Wish gives can be any amount its giver's maxima allow. A hit on itself in confusion goes by
the Pokémon's own Attack over its own Defense. What share a printed HP stands for is read off the simulator's
own display (`printedShares`): Champions rounds a percentage down and marks which side of a half or a fifth it is on, other
formats round it up. A Substitute bounds the hit it stopped, a delayed hit up to Gen 4 (Doom Desire) goes by the stats
of the turn its move was used, and of the stats an effect compared (Download) the one it took stays the largest, or becomes it where
the line shows that it took another. A Wish goes by the maximum of the one that made it, Strength Sap by the Attack it read. An amount that goes by HP and by no stat (Endeavor, what Leech Seed gives) says how
many times one Pokémon's maximum is another's; the HP Showdown's own damage rule reads tells which. Showdown then plays the answer: a line it still
gets wrong bounds the hit behind it, or only rules out the same hit again where some of its rolls already fit, since then
a weaker one can be right as well as a stronger one. The next answer starts from this one, until
one gets no further; the smallest changes are tried before spreads from anywhere,
and a maximum that cannot print the HP shown counts against them. The rolls are chosen together too: the fewest changes
that leave every Pokémon with a whole number of HP that prints all its lines. A roll that also sets a drain or a recoil has
to suit both Pokémon, and one a play refused is not asked for again.
When the last hit took what HP was left, the search can change the
earlier rolls of both Pokémon together to match the share it gave.
The Speeds stay as they are at first. Where a hit still does not fit, its points can come out of Speed, or go into it, as far as
every pair that only Speed put in order stays in that order. Where no spreads fit every hit, another item can be missing in the
hands of a Pokémon that has no part in the missed line: Showdown says how many times larger each item it consulted makes each
of that Pokémon's hits (`itemTimes`), and only an item under which everything fits is played (`solveSwapped`). Another maximum
moves every hit on a Pokémon at once, so there the ones that print the most lines are set first and held. An item Showdown
asked about by its name at the missed line (Heavy-Duty Boots) is tried as well, and the hits before are then solved again without the
item they were fitted with. The hits of a Beat Up go by the Attack of each party member in turn, so they order a bench that never came in.
Once every order has run out, and an amount that no hit dealt is still off, the hits are solved again from each of
the likeliest maxima: a heal cut to a whole number leaves only a few that print every line. What share of a maximum each cause
takes is learned from the trials, for all Pokémon together and for each alone (Stealth Rock goes by the type). Where one of those asks
for a hit no spread deals, they are solved once more under another ability, with the item that one needs where it stops sooner, and
under each item Showdown consulted there that moves it the right way (`solveHolding`). What changes a hit at its end (Life Orb) is asked
after the line that says how effective it was, and still counts for that hit.

A Speed that puts two actions in order can undo an amount before them: the same
chain mends that amount and holds the Speed. Where one Speed acts too early and
another too late, under the item held or one Showdown consulted for Speed, it
halves the gap; so it does for a third actor the first two leave out of order.
It also tries each Speed with the actor's other abilities, and fits all Speeds
again under an ability that upsets the order or an item that only now shows it was
wrong. An ability or item that puts something else on the same line may have mended
one of two wrong guesses, so the search tries the other from there, also on a
bystander whose ability stopped the move. When a Pokémon could
not move, hit itself or fainted before it acted, its choice was never shown, so
where its place in the order is wrong a trial walks every choice of that turn,
also where only an edit put it there; so it does for a move printed without its
target. A guess for it that fits an earlier turn stays beside the next one. It tries first the choices whose priority and Speed fit that place. Where an
ability says it drew a move in, the target shown is the last one to try. A line
`[from]` a move that brings queued ones forward (Round, the pledges) is still its
user's own choice. A move
that needs no target but names another one than the replay has that die drawn
again, and after several Speeds were put in order at once so has any other line
that isn't the next actor's. A choice Showdown refuses is mended before anything else, one slot at a
time. An unwanted secondary can hide that the wrong Pokémon acts next, or what an item
or ability did: the trial reports the line behind it.

A guess can sit where nothing points at it: an item given for an earlier hit
that now announces itself, keeps a move from being chosen, lets entry damage or
a secondary effect through or fails to make a field effect last, or the ability that stops a move.
The search asks which ability or item Showdown consulted there, changes that,
and the chain refits the hit it had been guessed for. In place of an item that
announces itself it first tries those that change that hit the same way. An item
that keeps an effect away can uncover an ability of the same holder, and that is
followed at once, as is a second effect that also ended too early. An ability a
transformed Pokémon shows is the one it copied. Where a move goes by the order of its
user's moves (Conversion) or its happiness, the search tries another first move, or
the other end of the happiness. Where
Download tells two defences apart, both stay as set while the chain mends the
hit before it.

An edit can add a die early or take one away, which gives every later die
another number: the trial moves them along and plays again. A duration drawn
earlier that comes out another length is drawn again. After every order of the search has run once, it goes on from the best
team with wider limits for as long as that reaches later turns.

`npm run crawl -- --history --until <UTC> --out <dir> --from <dirs>` walks all
eight ladders and Reg M-D including Bo3, each to an empty public search page.
Use an exclusive UTC date or a timestamp ending in Z. Repeat to resume or
advance the cutoff to catch up. The optional comma-separated input roots
hold earlier panels, daily bundles or saved replay JSON. New numbered gzip
batches under a format directory can join the walk between search blocks.
On restart, unchanged batches already imported in full can be skipped.
Rows beyond the cutoff and missing logs keep their source open for a later run.
If the public batch endpoint omits an id, the reader checks its public
JSON once before recording the gap. Each history block
publishes its cursor and independently readable gzip members together.
The search overlaps the oldest second and records a full page in one
second as a possible gap. Private links stay out. List formerly public
ids that must be withheld in `<history>/<format>/withheld.txt`, one
per line. Refresh the selection after a change. The readers report
the id as unavailable and leave the saved block intact. `--kind public` hides
published sheets too. The history root works as `--dir` for the grade.
`node scripts/lib/check-replays.mjs --coverage --dir <history> --regressions <root>
--runs @<file>` reconciles the published blocks with audit directories
listed oldest first. It counts every public id, including duplicate content,
and shows grades by view, month and commit. Each returned result counts
as finished. Graded counts completed evidence readings, including partial
replays. Every result except PASS counts as failed, including crashes and
rejected starts. Coverage counts validator conflicts with a public line by
commit and species or move. `--failures` includes the line and reason.
The timeout count includes single commands and packed
cases that reached their deadlines. Timings and reconstruction event totals give their own
sample counts. Use `--commit <sha>` to credit
one revision. With `--units` it emits only unsubmitted commands, resuming
canceled runs and leaving active ones alone. Without `--fold` this mode
covers every fold. Use `--kind mimic` separately for planted truth.
Add `--pack 32 --stage <dir>` to `--coverage --units` to group cases of a
history block for the shared queue. Keep the staged manifests with the
runs. Each case still gets a fresh process and its own timeout. A
preempted unit can resume its finished cases on the same commit, and
coverage reads the compressed results one history block at a time.

`node scripts/lib/replay-screen.mjs --dir <history> --regressions <root>
--units` emits compressed public audit jobs over every downloaded game.
Use `--runs @<file>` as above, `--retry` for crashed units, and omit
`--units` to report. `--failures` shows individual development cases.
The screen tries one legal starting pair (`--trials <n>` to try more)
and checks complete witnesses from fresh commands. It grades playback
only. Hidden-set quality and the full search use `check-replays.mjs`.

`npm run crawl -- --sample 5000 --until 2026-12-20 --days 35 --windows 4 --out <dir>`
samples each extra format from four search windows per UTC day before the end
date. `scripts/lib/replay-corpus.mjs` caches search pages, fixes the order by date
and replay ID and saves small gzip batches, including withdrawn games as unavailable.
Repeat with the same dates to resume. A busy ladder's search windows are a sample.
For sparse ladders, `--fill-gaps <ids>` also walks the search cursor, appending
the new IDs once and recording timestamp boundaries without a secondary cursor.
`npm run crawl -- --regressions --out <dir> [--from <saved-dir>]` restores and
verifies the separate original 172 against `scripts/fixtures/replay-regressions.json`.
Its completion flags record the first grade, never permission to pass a partial.
Public panels keep each preview matchup (player pair without preview) in one
fold, half for development and four held-out eighths. Repeated games of the
regression matchups stay in development. Sampling balances date and rating.
`node scripts/lib/check-replays.mjs --units --dir <panel> --regressions <root>
--format <id> --fold dev` writes audit.sh commands. Use `--kind regression`
for the original cases, `--kind mimic` for a simulator battle following the
public choices where legal (published teams in VGC, planted teams seeded by
the preview and actions elsewhere). `--kind recorded` grades local input logs
in all three views, reporting any change since recording or incompatible
team separately. `--kind planted` and `--kind fuzz` use
independent seeded legal teams from `scripts/lib/replay-plants.mjs`, the latter
with a wider draw of species, equipment, moves and investments. `--first <n>
--count <n>` selects seeds per fold. One seed in five plays up to 60 turns,
the rest up to 12. The grade distinguishes a capped log from a natural finish. The default is the public spectator, both teams hidden.
`--report <background-run-dir> [--failures]` grades every submitted case, with
player views separate, against fresh commands and the format validator in
`scripts/lib/replay-grade.mjs`. Unavailable, custom-rule and no-turn inputs are
counted separately. On a failed start the reader reports a public
preview, Mega Evolution or directly chosen move that stays rejected with its
ban lifted separately from a missing legal guess. Both fail
the grade, as do an unfinished run, removal, broken proof or partial.
Add `--compare <prior-run-dir>` to check the same cases and report individual
gains and losses. Pending views remain in the submission total. The
finished counts and their Wilson interval leave out pending and excluded
views. Only independently known teams contribute to true-set retention,
with the VGC usage cut shown separately. Successful views have their
own narrowing and bits per seen Pokémon, with standard errors grouped
by battle. The report separates Pokémon with a narrower stored stat
from those with fewer EV vectors. The two counts can overlap. A replay
whose fresh commands diverge records the first
disagreement with the observed channel, even after the last turn opening.
The VGC reference records oversized internal priority pools and separately
tests reducing them to a legal team retaining observed and queued moves.
`--audit <n>` tries up to n legal changes per hidden field and view.
It uses the original commands on known teams. For a public replay it
uses the verified completion and reports those tests separately under
`witnessAlternatives`. A fresh match can disprove an exclusion. A miss
remains unresolved.

In closed-sheet player views, after a rebuild (an incomplete one up to the lines it shares with
the replay), each unshown item and ability that bears on the replay is played in the rebuild in
place of the guess. One that makes a visible line differ is ruled out, unless a die, a stat, an
unseen move or an HP figure could explain the difference, or the line is a choice the replay never
showed. Past HP amounts alone, only a later line its own handler printed counts. After a hidden
stat was read, only such a line or a refused choice counts, and in a run that also changed another
value (each of the holder's own abilities is paired with an item, and every combination of the other
hidden slots that bear is tried) only the guarded holder's own line or refusal on every live branch.
If another changed value announces itself first, its own guarded replay of the same
assignment can prove that line. A forced shuffle of lead effects must account for the
entire observed opening, including duplicate lines. Only the first extra announcement
can refute the assignment, and the guarded holder must have printed it.
When Showdown replaces the whole move request, a disabled slot must name the effect
that disabled the observed choice. Item Clause carries the result to teammates. A doubles spectator keeps long item lists together after these checks, leaving the budget for holders with at most eight possible items. For other holders, each class groups equipment that plays alike: a value plays as the others only if its runs under each of its holder's abilities reached the replay's end doing nothing, or no run under any of them asked for one of its handlers, and each Pokémon's classes are read in turn with its teammates', the class holding the rebuild's own equipment first. A refutation holds only over the whole teams its runs play, each value on its slot's list and Item Clause passed, with every outcome of each die thrown after the candidate acted or locked a choice, and every mix of outcomes of the dice before it that the replay does not rule out (a line before the act, within the lines the rebuild shares with the replay, that no HP figure, order, hidden stat or later die explains, a move line Showdown amends in place, such as a later `[miss]`, read to where it stops amending it), forced through the interceptor's pins and read back off its trace, the teammate values read on every run the verdict stands on, a run ruled out included, tried too, until no run reads more. Every closed run records what Showdown asks the equipment for through `equipment.mjs`. For the additional formats the same reads order further guesses beyond the usage prior. Over the class limit, read the groups Stage 2A covered and the empty slot
as space allows. The remaining pairs stay wide, grouped by ability.
Each class that fits is read once, cheaply (one evidence pass, its hits over the natures left open, and whether the
swapped log replays), and never rebuilt: one that shows otherwise keeps what its read left. The
settle after Stage 2A refutes something, and a class read again, read the same way. A class of one item keeps it off its teammates' hidden lists (Item
Clause), so its Speed orders do not union their speeds over it. A class read before a teammate's
item was ruled out is read again on the narrower lists. Each class keeps its own knowledge and
orders, clamped to the knowledge before the split. In singles the reading of a
rebuilt team before any refutation sizes the checks. One pass then uses newly
proved exclusions. In doubles the checks run before the final reading and
the class search has at least as much work as those checks took. Stage 2A
budgets a base replay per value, each slot its share. A reused hidden equipment
row contributes the cost of its original simulator query to the reading's
estimated work. Stage 2B budgets the classes at their average
cost so far and can spend the first reading's estimated savings too. The grade counts
only the simulator events actually dispatched.

In additional Champions player views a long item list can leave every
spread open. A final pass can group the surviving items and read each
group with all remaining abilities and the other hidden slots open.
An item the simulator found stateful can get its own replay from the
start. A group that leaves every spread open can be split again after
the other holders have had a turn. Only a complete cover can narrow
the original reading. A group left unread or a budget stop leaves it alone.

The evidence probe for a heal calls the same simulator method as the original.
A direct Pokémon heal must stay direct even when battle-level healing is blocked.
Evidence also reads, through the simulator: switch-in stat comparisons, end-of-turn heals that do
nothing at full HP, a pinch berry's confusion (which settles the nature, unless hidden equipment on
the field could stop it), HP thresholds of the user's own moves and of multi-hit gates, and recoil
or drain spans over the hits of one move. Weather suppression asks the abilities the Dex marks as
suppressing it.

The fuzz audit retries unresolved kept sets with the recorded choices. The rebuilt input log
counts as a witness only when it reproduces the observed view in a fresh simulator.
The oracle checks the immutable lines after a mutable log entry under both possible offsets
when the simulator could remove that entry.

At a divergent switch, the order reader requires the first switch shown for a candidate slot in
that sequence to match. It checks the replay's prior lines for both outgoing identities and sets
aside the pair if either could be a disguise. The HP reader sets aside a divergent switch-in if
either log could be showing a disguise. For a matched HP display in disguise it remembers
which Pokémon printed the line, even when the entrant fainted before the display was read. For an HP change it follows the recipient
Showdown logged, even after a replacement wearing the same disguise enters that slot.
A public move category can constrain the original target's stats only when no
redirection handler could have changed the target shown.

The final closed-sheet evidence pass can read a hit across the allowed natures when it reads
one stat per unresolved Pokémon. A source HP read confined to base power or attack
can use the same pass when the row budget covers every source state and the HP
probe has no other equipment assignments to cover. A base power callback with no
HP or stat reads runs in each row. When HP matters, only the source's HP may be
read, at base power and optionally at attack. The probe keeps both results together
or uses the exact HP state.
Each nature subpass of that pass, and of the closed focus
settle, reads so the hits that read a stat of the Pokémon whose nature it fixed. Its damage rows keep the union of possible outcomes and cannot
prove a die roll. When a closed equipment pass reads just one hidden stat against a known
opponent, it also keeps which actual stats can give the displayed HP, projecting them back
to Stat Points per nature and pairing a defence with its own HP. Alternate preparations combine
their HP outcomes only when every branch supports the same stat and form. Otherwise,
or after a capped projection or a survival announcement, the nature passes handle it.
The score census tracks deferred and later-read hits by observed replay line.
When hidden equipment can change move preparation, this pass replays the move from its start
under each relevant assignment and unions the damage and HP rows. It reads the first target of
a single-target damage batch and widens the change if it cannot evaluate every assignment.

HP transitions that share a simulator result use the same immutable table.
The decoder builds HP masks and pair lists separately on first use.
The per-scaffold transition cache is bounded. An uncached group is
expanded again from the same simulator results. A damage class can
share a row at equal current HP across maxima when it ran no Damage
event. Hidden assignments are installed only on a fresh event query.
Within one input log, nature passes can reuse a hit's damage rows for
identical stat and HP patches and the same ordered equipment assignments.
For a prepared move the key includes the assignment already installed
when Showdown prepared that branch. These answers share a bounded cache.
For the evidence display a Speed order needs before and after counts
only when it drops a value. A measurement can be reused within one pass
when the keys, domains, budget flag and numeric ties match exactly.
`ENCOREABLE_VERIFY_ROWS` compares the measurements, shared class rows and event answers.
On the cluster pass `--verify trace,rows,targets` through the score script.
Spectator rebuilds with both teams guessed and short trials of additional
formats reuse identical plays from a turn's snapshot. In those searches
a short trial can also reuse an identical failed
play from turn zero and take a snapshot of its own team at the previous
trial's divergent turn. A restart that clears the dice on a turn
can take another snapshot there. Resume only with the same
earlier dice and choices, including the choice layout for a nonzero
variant. A success is always replayed from the start. Trials with no
disguise user can share a plan for identical public lines and the same
preview permutations. With a disguise user, trials can reuse the entrances
the same lines and that side's unchanged simulator sheet force, before
applying the trial's own reading. When visible targets and hidden choices share a
turn, try the carried choice again after the simulator reveals how many
choices are hidden. `ENCOREABLE_VERIFY_PROBES=1` replays each reuse.
In short doubles trials for additional formats, skip rerolling a target
sampled solely to resolve priority when Showdown finds no callback
for any of its alternatives. `ENCOREABLE_VERIFY_TARGETS=1` tries every
other face and compares the resulting play, including the other dice.
When the simulator calculates a hit after naming a different recipient
on a bare move line, a trial can reuse the failing score across damage
rolls if no target reads remain to check. The same switch replays those
probes and compares the scores and move lines.
`npm run score -- --tier full
--views both@spectator --verify probes` replays each reuse and compares the simulator answer.
A stored target follows its user through position swaps. Open-sheet rebuilds reuse identical
plays from a turn's snapshot. `npm run score -- --tier full
--verify probes` replays each reuse and compares the simulator answer. `--verify trace,rows,targets`
also carries the three evidence and choice checks through the queue. A forward pass over
narrowed HP histories keeps the groups whose keys read the same rows all the way through.
On Champions open sheets the simulator's empty Pokemon handler lookups are reusable for
the same status, volatiles, ability, item, species and slot conditions. Review those inputs
on pin changes. The probes and rows checks ask Showdown again on every reuse.
Within a simulator base power class the rows check also runs the original power callback
when the fast pass shares an answer across attack and defence. Sharing requires that neither
stat was read at base power, no die was thrown, and the move and battle stayed unchanged.

Open-sheet HP lookahead can suggest spreads and dice together. It tries either side first
when guessing both, conditions linked teammates on one another and can use the party the
rebuild chose when it read the hidden party. If the rolls do not fit, it walks the recorded
HP paths backwards and tries other spreads on a copy. The dice picker can use what an
earlier hit left a Substitute to match a later heal or recoil. If the remaining HP
disagrees with the rebuild, the evidence keeps the full HP band. The simulator must
play through the prefix again. Evidence still allows every possible party.
In the extension an open-sheet search uses up to four threads,
starting probe workers only when several probes can run together.

A new file goes in the row it fits. If it fits none, ask the owner first, naming the file. `.mjs`
is a Node module. `.js` under `scripts/client/` and `extension/src/` is browser code; `.js` under
`scripts/fixtures/` and `scripts/server/` is CommonJS. Scratch scripts live in the session
scratchpad and get deleted. Only a battle worth keeping goes to `recordings/local/probes/`.

## Facts that cost time to learn

- **Champions stats at level 50:** HP = base + SP + 75; every other stat = base + SP + 20, then
  the nature with 16-bit truncation. One Stat Point is one stat point, exactly invertible. At most
  32 per stat, 66 in all, every IV 31. Every move's base PP is capped at 20. A VGC team still needs
  six Pokémon. Champions National Dex uses Level Clause Mod and the full National Dex
  move pool. Its teams can be of different sizes. Ask the simulator for HP at each investment.
  When Showdown changes a maximum during play, the Stat Point reading stops at the change.
  Later displays cannot be checked against the initial HP table.
- **EVs and IVs:** `scripts/lib/inference/evs.mjs` keeps IVs per EV investment and projects
  Showdown HP displays and the shared Speed reader's orders over them. EV counts,
  ranges and linked sliders require a common nature under the format's total EV
  limit. A vector counts once across all natures. Ranges can include combinations
  without a whole-battle witness. An EV-only pin starts with compatible IVs and
  natures. A whole-set pin fixes those and the exact move variants. Missing
  investments count as zero in the pin and in the packed witness.
  The EV reader uses the shared simulator damage rows for direct hits that
  read at most one unresolved stored stat per participant. For an ordinary
  knockout every roll reaching the preceding HP fits. Under hidden
  equipment, ask about preparation and delivery on their own budget.
  A single uncertain chance before the calculation is usable when
  replaying its other outcome under each assignment gives a miss
  without another draw. Stop a row when a raw roll reaches every
  possible starting HP. It needs no further delivery probes.
  The same lower bound applies to fixed damage.
  For a surviving target pair the rolls with all HP losses the two displays allow. Once a pair can add no new support
  to either stat or any maximum, the reader can skip it. The saved rows go
  to later hits without spending what their full products would have had.
  For two unknown inputs, keep the maxima supported by each asked pair.
  An unasked pair keeps all maxima. At the end, intersect hits that read
  the same two stored stats and maximum, then project back through the
  other observations and the recipient’s HP links. Private trials contribute nothing.
  When the sole unknown input is the recipient's stored stat, carry
  that stat with each possible current HP at each maximum, including
  through visible recovery. A gap loses the exact HP. A change of form
  interrupts that history only for its identified actor, or for everyone
  if the actor is unknown. For counts, slider
  edits and pins, keep the strongest of those stat links to HP on each
  Pokémon. Other links still contribute their individual stat bounds.
  Showdown's randomizer distinguishes damage from other dice of the same size.
  Rows with the same input to modifyDamage can reuse its answer when only
  calculateStat read the changed stats. `ENCOREABLE_VERIFY_ROWS` compares
  each reused table with a fresh one and checks the projection against
  every stat pair. When hidden equipment can change move preparation
  or damage delivery, a known attacker can still constrain a hidden
  defender. An exact hit on a supplied team can also constrain the
  hidden attacker. If a changed critical-hit chance is the only
  difference in a draw, replay the public outcome. Before a holder's
  first attack, try its attack condition both absent and freshly
  initialised by its item. The replay itself can also apply a condition
  during the hit. A possible accumulated counter leaves the hit out.
  Replay preparation under each relevant assignment, try
  every input to the stored stat, and ask Showdown's Damage event
  at every possible starting HP. Keep the union including the raw
  damage. A partial table proves nothing. Otherwise the guarded
  calculation still has to agree under every relevant alternative.
  A changed form, another stat, an unknown HP dependency or an incomplete
  calculation also leaves the hit out.
  The CLI and Replay evidence also report bounds on the initial stats these
  observations narrow, including when every EV investment still fits.
  For visible HP changes from items, abilities, status, weather,
  conditions on entry or between turns and a held item after a move,
  replay the callback at every HP the previous display and the surviving
  maxima permit. A knockout requires the callback to leave zero HP.
  A self-targeted status move can supply its own HP
  cost or recovery, including one that depends on the weather, when
  its original Hit callback prints only that change and reads no
  volatile. For an ordinary move heal, run Showdown’s move
  effects on each recipient separately, even if they share one move.
  Skip post-move effects that read a
  previous damage total or hidden hit targets. For recoil after one
  direct hit, try every damage total compatible with the earlier
  displays in Showdown's recoil callback. Keep both maxima open when
  an alternative changes the answer or the table cannot finish.
  The search can also fit the earlier target's HP and defence under
  the trial equipment to match the user's loss. Consecutive displays carry
  forward the surviving HP values at each maximum. A condition, status
  or weather effect must match the public cause and HP line. Skip callbacks that
  depend on hidden counters, duration, source or order. If a callback
  asks one yes-or-no question of the generator, check both answers
  under the hidden alternatives and require the same HP. For a delayed heal
  naming a teammate, ask what the slot condition stored at each possible
  maximum, then replay its end for the recipient's possible HP values.
  Only fresh numeric writes can link the two. The generation's callbacks
  decide whose HP matters. `ENCOREABLE_VERIFY_ROWS` also checks each
  grouped answer against a separate dry run.
- **Choices and turns:** read legal choices from `side.activeRequest`, never from scraped
  protocol. An executed move may name a fainted ally without its position.
  Try legal targets on that side first. A Z-Move's displayed name can match multiple base moves. Check Showdown's
  `canZMove` options and keep unobserved bases as guesses. When a type
  change names the base of a powered move, match its original slot even
  if the attack changes name. A trial of another possible base puts
  it ahead of slots offering the same attack. A queued move may
  announce itself before its user acts or execute during a switch. Use the Dex's
  callback and that announcement to order guesses. Turn boundaries cannot be
  found by counting lines, so replay one line at a time.
  A partial saved rebuild opens only through the last turn opening verified by a fresh replay
  of its input log on the original channel.
- **Bundled mods:** include the generations the validator consults in `BUNDLED_MODS`.
  Gen 9 National Dex checks older items against their past generations and follows
  learnsets across games. A missing mod can silently change the validator's answers.
- **No team preview:** Gen 3 OU starts on the first switch. Order the roster by first
  sighting. Attach the guarded equipment reader before the last player command
  starts the leads. Fill to the announced team size with replaceable legal guesses named
  Unseen. Their species and sets stay unknown in the evidence. A public move ID
  can have several typed variants. Ask the Dex and validator for the names and IVs.
- **Never send `/choose default`:** it records a move without its target, and the input log
  cannot be replayed. A hidden disable can force Struggle, recorded as `move struggle`, which no
  request offered. On a doubles trial resumed from a snapshot, attach
  the target recorder to the copied input log too. Search hints replay
  the commands of failed trials.
- **Comparing protocol:** go through `battleLines()` in `protocol.mjs`, which normalises room
  noise, including player updates, and the newer wording of the ladder. Public replays come from
  upstream's latest simulator, not our pin.
- **Seeds and state:** seeds are strings (`sodium,…` is SodiumRNG). Never regenerate a team from a
  seed; read the packed teams from the input log's `>player` lines. `State` is not exported, so use
  `Battle.toJSON()` and `Battle.fromJSON()`.
- **Views:** a public replay is the spectator's view (channel 0), with both sides' HP as
  percentages. A page downloaded from the battle room shows the uploader's own HP exactly.
- **Limits:** every rebuild and inference names why it stopped and every search limit it hit (the
  `stopped:` line of `npm run reconstruct`). A run that reproduced the log is proof whatever limits
  it hit on the way; most finished ones hit some, because wrong guesses get small budgets first. A
  run that did not reproduce it proves nothing about what it did not reach.
- **Recordings and the pin:** `npm run replay` fails on regmb-23 because the pinned simulator
  rejects its recorded Memento without a target. `npm run score` grades the battle its input log
  plays now.
- **Local server:** it rebuilds the simulator when it starts after provisioning. If
  `npm run replay` reports the servers did not come up, start `npm run serve` and wait for ports
  8000 and 8080. A server killed mid-build leaves `runtime/dist` broken, and the next start fails
  loading learnsets: delete `runtime/dist` and run `node build` in `runtime/`.

## Dead ends — do not retry

- **Searching for a seed.** Dice are settled one at a time, by ordinal, as they are thrown.
- **Editing damage after the fact.** The damage ladder is sparse; force the dice instead (`>rng`).
- **Rules of ours** ("Choice Scarf is ×1.5 Speed") **and hand-written lists of kinds.** A list
  skips what it does not name; that is how `'instaswitch'` went unread. Classify exhaustively, and
  make a check fail on anything unclassified (`ACTION_KINDS` in `speed.mjs` is the model).
- **Reading a failed rebuild line as a wrong guess.** It can also be a search out of budget, or a
  bad hand-off between rounds. The fuzz retries with the real spreads to tell them apart.
- **Wall-clock limits in anything that decides a verdict.** They make results machine-dependent;
  count work instead.
- **`@pkmn/client` and `pkmn/engine`.** The first is not needed: the simulator tracks its own
  state. The second has no modern generations.

## Archive

The old documents are history at commit `c4c2351`, for example
`git show c4c2351:docs/engineering.md`. That covers `docs/` (`engineering.md`, `plan.md`,
`open-sheet-plan.md`, `closed-sheet-plan.md`, `evidence-catalog.md`, `extension.md`,
`branching.md`, `evidence-by-hand.md`) and the folder READMEs. Among those,
`recordings/local/probes/README.md` says what each probe recording must conclude. Read the archive
only when a line here points there; it is not maintained.

The plans and open problems this file listed until the scorer existed (closed team sheets phases
2-7, inferring both sides, usage priors, search limits, the 2026-10-23 audit) are at
`git show 07236ff:AGENTS.md`. What to work on next comes from `npm run score` and the catalog.
