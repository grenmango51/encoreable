import { read } from './ocr.mjs';

const red = (r, g, b) => r > 114 && r - g > 70 && b < r;
const blue = (r, g, b) => b > 130 && b - r > 60 && b - g > 45;
const purple = (r, g, b) => b >= 180 && b - g > 65 && b - r > 55 && r > 55;
const yellow = (r, g, b) => r > 160 && g > 185 && b < 90;
// Champions highlights part or all of some banners in yellow.
const lettering = (r, g) => r >= 181 && g >= 181;
const dark = (r, g, b) => r < 116 && g < 121 && b < 150;

// Keep the immediately preceding mask for each field. Compare before OCR,
// so a minute spent deciding costs roughly one reading per visible label.
function changed(a, b, numbers) {
  if (!a || a.pixels.length !== b.pixels.length) return true;
  let delta = 0;
  for (let i = 0; i < b.pixels.length; i += 3) if (a.pixels[i] !== b.pixels[i]) delta++;
  return delta * 3 > (a.ink + b.ink) * (numbers ? 0.07 : 0.18);
}

export function scanner(ocr, layout = 'auto') {
  const cache = new Map();
  let lastPreview = -Infinity,
    lastMenu = -Infinity,
    lastTarget = -Infinity;
  return function scan(frame, time) {
    const { w, strip, count } = frame;
    const small = frame.sourceHeight < 540;
    const broadcast = layout === 'broadcast';
    const phone = layout === 'phone' || (layout === 'auto' && w > 1990);
    const middle = Math.round(w / 2);
    // Compact landscape phones use the lower HUD and a narrower
    // safe area than wide phone displays.
    const compact = phone && w < 2240;
    const inset = phone ? Math.min(30, Math.max(0, middle - 1170)) : 0;
    const events = [];
    function once(id, region, numbers = false) {
      const prev = cache.get(id);
      // A bar in motion can briefly look like a different, high-confidence
      // number. Re-read once it settles, even if only a few pixels changed.
      if (prev && time - prev.time < (numbers ? 1 : 8) && !changed(prev.region, region, numbers)) return prev.answer;
      const answer = read(ocr, region, numbers);
      cache.set(id, { region, answer, time });
      return answer;
    }
    function banner(y, key) {
      const x = middle - 656;
      const flash = count(x, y, 162, 43, dark, 3) < (small || phone ? 220 : 365);
      // A white flash can wash out the whole background underneath
      // a message. Check the first few letters before retrying the line.
      if (flash) {
        if (key !== 'message') return;
        const ink = count(x, y, 110, 43, (r, g) => r >= 229 && g >= 229, 2);
        if (ink < 85 || ink > 440) return;
      }
      // Streamers can upscale blurry text into a high-resolution frame.
      // Keep the clean-frame fast path but retry faint or broken letters.
      const readings = new Map();
      for (const cut of flash ? [229] : small ? [138, 120, 160] : [181, 138, 160, 120]) {
        const line = strip(x, y, 1312, 50, {
          color: cut === 181 ? lettering : (r, g) => r >= cut && g >= cut,
          stretch: 1.04,
        });
        if (line.ink < 215 || line.left > 32 || line.bottom - line.top < 19 || line.ink > 18000) continue;
        const trial = once(key + cut, line);
        if (trial.text.length <= 3) continue;
        if (!readings.has(trial.text) || readings.get(trial.text).confidence < trial.confidence)
          readings.set(trial.text, trial);
        if (trial.confidence >= 83) break;
      }
      const [best, ...alternatives] = [...readings.values()].sort((a, b) => b.confidence - a.confidence);
      if (!best) return;
      const result = alternatives.length ? { ...best, alternatives } : best;
      if (result.text.length > 3) events.push({ kind: 'message', time, ...result });
    }
    banner(794, 'message');
    if (phone && (!events.length || events[0].confidence < 50)) {
      banner(740, 'raised');
      if (events.length === 2) events.splice(events[1].confidence > events[0].confidence ? 0 : 1, 1);
    }
    if (events.length && count(middle - 656, 847, 185, 42, dark, 3) > 480) banner(846, 'second');

    if (
      !broadcast &&
      count(middle + 606, 160, 262, 730, red, 8) > 1200 &&
      count(middle - 862, 160, 412, 730, blue, 8) > 1300
    ) {
      if (time - lastPreview > 12) {
        const slots = Array.from({ length: 6 }, (_, i) => {
          const y = Math.round(167 + i * 126.5);
          return {
            species: read(ocr, strip(middle - 820, y, 282, 42)),
            item: read(ocr, strip(middle - 771, y + 45, 283, 41)),
          };
        });
        events.push({ kind: 'preview', slots, time });
      }
      lastPreview = time;
      return events;
    }
    // Item/ability popups consist of two right- or left-aligned lines.
    for (let side = 0; side < 2; side++) {
      const edge = compact ? 188 : phone ? 257 : 152;
      const x = side ? w - edge - 380 : edge;
      const name = strip(x, 394, 380, 46);
      if (name.ink < 220 || name.ink > 4300 || (side ? name.right < 440 : name.left > 28)) continue;
      const value = strip(x, 440, 380, 44);
      if (value.ink < 175 || value.ink > 4300 || (side ? value.right < 440 : value.left > 28)) continue;
      if (count(side ? x + 180 : x, 394, 200, 90, dark, 3) < 1160) continue;
      const owner = once('owner' + side, name);
      if (!/[a-z][’']?s\s*$/i.test(owner.text)) continue;
      const effect = once('effect' + side, value);
      if (effect.text) events.push({ kind: 'effect', time, side, owner: owner.text, ...effect });
    }

    if (broadcast) {
      // The public feed puts all four percentage cards along the lower edge.
      for (const [index, x] of [40, 352, w - 634, w - 322].entries()) {
        const name = strip(x, 951, 205, 40, { slant: 0.26, threshold: 211 });
        // Stop before the small percent sign. OCR can merge it into the last digit.
        const hp = strip(x + 87, 1004, 96, 50, { slant: 0.26, threshold: 220 });
        if (hp.ink < 180 || name.ink < 240 || hp.ink > 2400 || name.ink > 2700) continue;
        let value = once('hp' + index, hp, true);
        if (value.confidence < 80 || (hp.right - hp.left > 45 && value.text.replace(/%/g, '').length < 2)) {
          const second = once(
            'check' + index,
            strip(x + 87, 1004, 96, 50, { slant: 0.26, threshold: 220, stretch: 1 }),
            true,
          );
          if (/^\d{1,3}%?$/.test(second.text) && parseInt(second.text) <= 100 && second.confidence > value.confidence)
            value = { ...second, alternativeText: value.text };
        }
        if (!/^\d{1,3}%?$/.test(value.text)) continue;
        events.push({
          kind: 'hp',
          time,
          side: index < 2 ? 0 : 1,
          slot: index < 2 ? index : 3 - index,
          owner: once('name' + index, name).text,
          ...value,
        });
      }
      return events;
    }

    const hud = [];
    for (let index = 0; index < 4; index++) {
      const side = index < 2 ? 0 : 1,
        slot = index % 2;
      let x = side
        ? w - (compact ? 360 : phone ? 405 : 333) - slot * 399
        : (compact ? 190 : phone ? 225 + inset : 155) + slot * 399;
      let y = side ? (phone && !compact ? 59 + Math.round(inset / 2) : 72) : compact ? 988 : phone ? 980 : 954;
      if (phone && !side && count(x + 25, 904, 210, 41, blue, 3) > count(x - 5, y - 20, 210, 41, blue, 3)) {
        x += 30 - inset;
        y = 924;
      }
      if (count(x - 5, y - 20, 210, 41, side ? red : blue, 3) < 280) continue;
      // Upscaled streams can show a dark, thin name and digits even
      // when the video reports HD. Retry each unreadable card independently.
      let card;
      for (const soft of small ? [true] : [false, true]) {
        const cacheKey = soft ? 'dim' : '';
        const name = strip(x, y - (compact && side ? 16 : 20), 218, compact && side ? 32 : 40, {
          threshold: soft ? 155 : 207,
          slant: 0.25,
        });
        if (name.ink < 165 || name.ink > 2600) continue;
        const owner = once(cacheKey + 'name' + index, name);
        if (owner.text.length < 2) continue;
        const hp = strip(x + 70, y + 51, 175, 46, { slant: 0.29, threshold: soft ? 178 : 226, stretch: 1 });
        let value;
        if (side) value = once(cacheKey + 'hp' + index, hp, true);
        else {
          const current = once(
            cacheKey + 'now' + slot,
            strip(x + 85, y + 52, 95, 45, { slant: 0.26, threshold: soft ? 165 : 211 }),
            true,
          );
          const max = once(
            cacheKey + 'max' + slot,
            strip(x + 190, y + 63, 60, 35, { slant: 0.26, threshold: soft ? 158 : 211, stretch: phone ? 1 : 1.25 }),
            true,
          );
          value = { text: current.text + '/' + max.text, confidence: Math.min(current.confidence, max.confidence) };
        }
        const reading = { kind: 'hp', time, side, slot, owner: owner.text, ...value };
        const current = side ? /^\d{1,3}%?$/ : /^\d{1,3}\/\d{0,3}$/;
        if (!card || current.test(value.text)) card = reading;
        if (current.test(value.text)) break;
      }
      if (card) hud.push(card);
    }
    const menuX = w - (phone ? 506 : 429);
    const menuY = phone ? 521 : 570;
    const choosing = count(menuX - 75, menuY - 24, 376, 515, blue, 6) > 540;
    if (hud.some(x => x.side === 0) && hud.some(x => x.side === 1) && choosing) {
      const owner = hud.find(
        h => h.side === 0 && count((phone ? 157 : 88) + 399 * h.slot, phone ? 940 : 914, 338, 14, yellow, 2) > 80,
      );
      // Blue attack animations can cover the menu area. A turn
      // needs either the selected card or a readable friendly HUD.
      const both =
        hud.some(h => !h.side && /^\d{1,3}\//.test(h.text)) &&
        hud.some(h => h.side && /^\d{1,3}%?$/.test(h.text) && parseInt(h.text) <= 100);
      const controls = !compact || count(w - 395, 580, 325, 418, purple, 5) > 370;
      if (controls && (both || (!events.some(e => e.kind === 'message') && (owner || hud.length >= 3)))) {
        if (time - lastMenu > 4) events.push({ kind: 'decision', time });
        lastMenu = time;
      }
      if (owner && count(menuX, menuY, 218, 37, dark, 3) > 530) {
        const moves = Array.from({ length: 4 }, (_, i) => {
          const y = menuY + i * 129;
          const primary = once('choice' + i, strip(menuX, y, 257, 43));
          if (!small || (primary.confidence >= 75 && /[a-z]{3}/i.test(primary.text))) return primary;
          const soft = once('dimChoice' + i, strip(menuX + 2, y, 253, 43, { threshold: 135 }));
          return soft.confidence > primary.confidence || !/[a-z]{3}/i.test(primary.text) ? soft : primary;
        });
        events.push({ kind: 'moves', owner: owner.owner, moves, time });
      }
    }
    events.push(...hud);
    // The target chooser can appear between two decisions. Record both the
    // selected card and the move. A visible cursor is only an intention.
    const top = phone ? 232 : 248;
    if (count(middle - 435, top, 870, 255, red, 6) > 1100 && count(middle - 435, top + 360, 870, 255, blue, 6) > 1100) {
      const selected = [-250, 250, -250, 250].findIndex(
        (a, i) => count(middle + a - 160, top + 80 + (i > 1 ? 360 : 0), 320, 110, yellow, 4) > 480,
      );
      if (selected >= 0 && time - lastTarget >= 0.3) {
        for (const [slot, a] of [-342, 150].entries()) {
          const label = strip(middle + a - 5, top + 287, 249, 50);
          if (label.ink > 215 && label.ink < 3000 && count(middle + a, top + 287, 216, 50, dark, 3) > 760) {
            events.push({
              kind: 'target',
              slot,
              side: selected < 2 ? 1 : 0,
              position: [1, 0, 0, 1][selected],
              time,
              ...once('target' + slot, label),
            });
          }
        }
        lastTarget = time;
      }
    }
    return events;
  };
}
