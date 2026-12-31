# Encoreable

*Replay the position, not the video.*

An analysis board for competitive Pokémon. Take a finished Showdown battle and pick any turn. You
get the **real Showdown battle interface** at that exact position, and play it forward choosing
moves for **both** sides, with the dice under your control. Where the replay hides the opponent's
build, Encoreable works out what the replay allows, and the simulator proves it.

[Open Encoreable](https://encoreable.hoaianh517.workers.dev/) and try the example or paste a replay link.
Inference runs in the browser. Closing the tab stops work in progress.

Open the branch tree and download an analysis to move between browsers or between the
extension and website. **Import file** opens a separate copy with branches, teams and undo history.
Exporting from the library returns the original file. Download from the tree for the latest edits.
Backups can contain private links and teams. **Export summary** contains only counts by format.
[Privacy](https://encoreable.hoaianh517.workers.dev/privacy)

Build the static site with `npm run website` and serve `website/dist/` over HTTPS.
The build fetches a pinned Showdown client and checks the downloaded data against
`website/client-data.json`. Review any changed data before updating those hashes.

Built for **Champions VGC 2026 Reg M-D**, including best-of-three sets. Replay analysis also
supports these standard Showdown formats.

| Game | Formats |
|---|---|
| Champions | Battle Stadium Singles Reg M-D, OU, Doubles OU, National Dex |
| Scarlet/Violet | OU, National Dex, Doubles OU |
| Generation 3 | OU |

## The Chrome extension

The same board on play.pokemonshowdown.com, with no local server.

```
npm install
npm run extension
```

Then open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick
`extension/dist`. Node is needed only to build; the built folder runs on Chrome 111 or newer.

Or skip the build: every push to `main` publishes it as
[encoreable-extension.zip](https://github.com/grenmango51/encoreable/releases/download/extension-latest/encoreable-extension.zip).
Unzip it and load the `encoreable-extension` folder the same way. To update, unzip the new one
over it and press reload on the extension's card.

- **From the toolbar.** Click Encoreable and paste a Showdown replay link. **Open replay**
  resumes a saved analysis or starts at turn 1.
- **From a replay.** On replay.pokemonshowdown.com, pause at a turn and press **Play from here**.
  Encoreable looks for a matching team in this browser's teambuilder. Use **Import teams**
  to choose a team or paste a Showdown export for either player. Leave a side blank to infer it.
- **Hidden sets.** **Sets to test** shows the playable teams. **Replay evidence** separates
  observations from guesses and shows the remaining Stat Points or EVs and IVs. Gen 3 has
  no team preview. You can replace an **Unseen** teammate with another legal Pokémon.
  **Pin a Pokémon** tests one spread or set against the replay. The editor checks changes
  against the visible history before applying them.
- **Partial matches.** If the whole game could not be rebuilt, the recording opens only
  through the last turn whose opening the simulator reproduced. A search that stops early
  cannot rule out a team. Even on a complete replay some hidden values can stay unknown,
  and a combination of values within the displayed ranges may be impossible.
- **A best-of-3.** Games of the same set combine automatically once they are all in your
  recordings: the Stat Points shown are what every game allows.
- **Playing.** Both sides play in one room. Hover a move or a Pokémon for the dice
  controls (crit, roll, hit or miss, secondary effects, speed ties). Open the tree and click **+** before a turn to
  try another line while keeping the original. Use the pencil to name it.
- **Recordings.** The toolbar button opens the recordings page. Import any `.log.json`, pick a
  turn, press **Open**. **Export** gives back the exact file. If you rebuild the same replay
  with different teams, the new recording gets a numbered filename and the original stays available.

## Running it locally

Requires Node 22.18 or newer and Chrome or Edge. Run `npm install` once: it builds the pinned
Showdown, which takes about a minute. The battle UI is served from a clone of the Showdown client
in `vendor/pokemon-showdown-client`, built with `node build` (see Upstream).

| Command | What you get |
|---|---|
| `npm run battle` | A new battle in two browser windows, teams loaded, recorded when it ends |
| `npm run replay` | Proof that it reproduces exactly, and a replay page with a **Play from here** button |
| `npm run live -- --at 4` | That battle restored at turn 4, playable from both sides in the real UI |
| `npm run reconstruct -- --from <replay>` | A saved Showdown replay turned into a battle the commands above can use |
| `npm run reconstruct -- --from <replay> --p1 <export.txt>` | Supply player 1's team and infer player 2. Use `--p2` for the other side or supply both exports |
| `npm run stop` | Stops the local servers |

Each command has a `.bat` twin for double-clicking. Note the bare `--` in `npm run live -- --at 4`:
it tells npm the flags are for the script.

For the eight additional formats, a saved replay without team arguments starts with both
teams hidden. Use `--infer both` to do the same for VGC. Add `--certify` to try the ends of
the displayed investment ranges in the simulator. A question mark means no matching
replay was found for that end within the search budget.

## How it works

Showdown's simulator records an **input log**: the RNG seed, both teams, and every choice. Feed it
to a fresh simulator and you get the same battle, byte for byte. Cut it off at turn N and you get
the position at turn N, which the server accepts as a live room. A replay from the site has no
input log, so Encoreable rebuilds one, choosing the dice and the hidden builds that reproduce the
replay line for line.

The simulator is never modified, and we write no damage, accuracy or turn-order logic of our own.
Showdown's is the only source of truth.

## Upstream

- **Pokémon Showdown server**, https://github.com/smogon/pokemon-showdown, MIT. Pinned in
  `package.json` to an upstream commit.
- **Pokémon Showdown client**, https://github.com/smogon/pokemon-showdown-client, AGPLv3. Clone
  it into `vendor/pokemon-showdown-client` at commit `218cc779512d67961e8aea0ae666d319e8ccf398`
  and run `node build` there.

Neither is committed here.

Working on the code, or an agent? Read `AGENTS.md`.
