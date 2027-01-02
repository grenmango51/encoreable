/**
 * Replay entry points, shared with the content scripts (no simulator in the
 * page). These ids select a reader, never battle rules. The rules come from
 * the pinned format's Dex, validator and live requests.
 */
export const VGC = /^gen9championsvgc2026regm[a-d](?:bo3)?(?:@@@(?:silentflashfiremod|\+pokemon:\w+)(?:,\+pokemon:\w+)*)?$/;

// The order here is also the preference for a completed month's guesses.
// Another regulation may seed the search but never exclude a possibility.
export const REPLAY_FORMATS = {
  gen9championsbssregmd: ['gen9championsbssregmd', 'gen9championsbssregmc'],
  gen9championsou: ['gen9championsou'],
  gen9championsdoublesou: ['gen9championsdoublesou', 'gen9championsvgc2026regmcbo3'],
  gen9championsnationaldex: ['gen9championsnationaldex'],
  gen9ou: ['gen9ou'],
  gen9nationaldex: ['gen9nationaldex'],
  gen9doublesou: ['gen9doublesou'],
  gen3ou: ['gen3ou'],
};

/** The format itself, without the bans lifted for one old replay (`gen9ou@@@+pokemon:roaringmoon`). */
export const baseFormat = id => String(id).split('@@@')[0];
export const expandedFormat = id => Object.hasOwn(REPLAY_FORMATS, baseFormat(id));
export const replayFormat = id => VGC.test(id) || expandedFormat(id);
export const replayFormatId = id => /^(?:[a-z0-9]+-)?([a-z0-9]+)-\d+(?:-[a-z0-9]+pw)?$/i.exec(id)?.[1]?.toLowerCase();
