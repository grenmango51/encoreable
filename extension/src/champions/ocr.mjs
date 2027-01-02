// One OCR instance per scan. Feed the LSTM only a narrow, deskewed text
// strip. No screenshot, video frame or language request leaves the device.
export function recognizer(core, language) {
  core.FS.writeFile('/eng.traineddata', language);
  const api = new core.TessBaseAPI();
  if (api.Init('/', 'eng', 1)) throw new Error('Cannot start English text recognition.');
  api.SetPageSegMode(7);
  api.SetVariable('user_defined_dpi', '150');
  return (pixels, width, height, numbers = false) => {
    api.SetVariable('tessedit_char_whitelist', numbers ? '0123456789/%' : '');
    const ptr = core._malloc(pixels.length);
    if (!ptr) throw new Error('Not enough memory to read this frame.');
    try {
      const words = new Int32Array(pixels.buffer, 0, pixels.length / 4);
      for (let i = 0; i < words.length; i++) core.setValue(ptr + i * 4, words[i], 'i32');
      api.SetImage(ptr, width, height, 1, width);
      const text = api.GetUTF8Text().trim();
      return { text, confidence: api.MeanTextConf() };
    } finally {
      api.Clear();
      core._free(ptr);
    }
  };
}

// Coordinates in a 1080-high viewport. Team cards are centred even on wide phones.
// Video encoders often put wide phone footage into a 16:9 canvas.
// Require matching dark, flat borders with a sharp content edge on both
// sides. A fade or a dark scene on its own does not locate the viewport.
function gameInsets(data, width, height) {
  function border(length, span, step, across) {
    const limit = Math.floor(length * 0.18);
    const jump = Math.max(1, Math.floor(span / 48));
    function edge(start, direction) {
      for (let n = 0; n <= limit; n++) {
        const base = (start + n * direction) * step;
        let bright = 0,
          nonblack = 0;
        for (let i = jump; i < span; i += jump) {
          const k = 4 * (base + i * across);
          const light = Math.max(data[k], data[k + 1], data[k + 2]);
          if (light > 14) nonblack++;
          if (light > 36) bright++;
        }
        if (bright >= 8) return n;
        if (nonblack > 5) {
          // Allow a single blended row at a resampled boundary.
          if (n < 4 || n === limit) return 0;
          let contrast = 0;
          for (let i = jump; i < span; i += jump) {
            const k = 4 * (base + direction * step + i * across);
            if (Math.max(data[k], data[k + 1], data[k + 2]) > 36) contrast++;
          }
          return contrast >= 8 ? n + 1 : 0;
        }
      }
      return 0;
    }
    const a = edge(0, 1);
    if (a < Math.max(4, length * 0.015)) return 0;
    const b = edge(length - 1, -1);
    return Math.abs(a - b) <= 2 ? Math.round((a + b) / 2) : 0;
  }
  const top = border(height, width, width, 1);
  const left = border(width, height, 1, width);
  const ratio = (width - 2 * left) / (height - 2 * top);
  return ratio >= 1.52 && ratio <= 2.7 ? [left, top] : [0, 0];
}

// A dark arena can blend into black bars for several frames. Reuse
// the measured border while its outside stays black. Keep only the
// coordinates between frames, and forget them on a layout change.
export function videoRaster() {
  let left = 0,
    top = 0,
    w,
    h;
  return (data, width, height) => {
    const [x, y] = gameInsets(data, width, height);
    function stillBlack() {
      if (!(left || top) || w !== width || h !== height) return false;
      for (let i = 1; i < 20; i++) {
        const col = Math.floor((i * width) / 20),
          row = Math.floor((i * height) / 20);
        for (const edge of [0, 1]) {
          const pixel = 4 * (top ? (edge ? height - 1 : 0) * width + col : row * width + (edge ? width - 1 : 0));
          if (Math.max(data[pixel], data[pixel + 1], data[pixel + 2]) > 36) return false;
        }
      }
      return true;
    }
    if (!stillBlack() || ((x || y) && (Math.abs(x - left) > 2 || Math.abs(y - top) > 2))) {
      left = x;
      top = y;
      w = width;
      h = height;
    }
    return raster(data, width, height, left, top);
  };
}

export function raster(data, width, height, leftEdge = 0, topEdge = 0) {
  const scale = (height - 2 * topEdge) / 1080,
    w = Math.round((width - 2 * leftEdge) / scale);
  function offset(x, y) {
    return 4 * ((topEdge + Math.floor(y * scale)) * width + leftEdge + Math.floor(x * scale));
  }
  function count(x, y, dx, dy, test, step = 1) {
    let n = 0;
    for (let j = y; j < y + dy; j += step)
      for (let i = x; i < x + dx; i += step) {
        const k = offset(i, j);
        if (test(data[k], data[k + 1], data[k + 2])) n++;
      }
    return n;
  }
  function strip(x, y, dx, dy, { threshold = 185, slant = 0, color, stretch = 1.25 } = {}) {
    const rows = Math.round(dy),
      cols = Math.round(dx * stretch);
    const stride = (cols + 23) & ~3;
    const pixels = new Uint8Array(stride * (rows + 20)).fill(255);
    let ink = 0,
      left = cols,
      right = 0,
      top = rows,
      bottom = 0;
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const k = offset(x + i / stretch - (j - rows / 2) * slant, y + j);
        const r = data[k],
          g = data[k + 1],
          b = data[k + 2];
        if (color ? color(r, g, b) : Math.min(r, g, b) >= threshold) {
          ink++;
          pixels[(j + 10) * stride + i + 10] = 0;
          left = Math.min(left, i);
          right = Math.max(right, i);
          top = Math.min(top, j);
          bottom = Math.max(bottom, j);
        }
      }
    return { pixels, stride, rows: rows + 20, ink, left, right, top, bottom };
  }
  return { count, strip, w };
}

export function read(ocr, region, numbers) {
  return region.ink < 12 ? { text: '', confidence: 0 } : ocr(region.pixels, region.stride, region.rows, numbers);
}

const orange = (r, g, b) => r > 185 && r - b > 78 && g < 185;
const up = (r, g, b) => r > 185 && r - g > 65 && r - b > 25;
const down = (r, g, b) => b > 175 && b - r > 65 && g - r > 40;

// Read both the printed number and its adjacent orange gauge. A disagreement
// is a review hint. Never apportion the team's remaining points automatically.
export function readCards(frame, ocr) {
  const { w, count, strip } = frame;
  const dx = (w - 1920) / 2;
  const stats = count(dx + 1000, 212, 80, 24, (r, g, b) => g > 180 && b < 90, 2) > 160;
  const slots = [];
  for (let i = 0; i < 6; i++) {
    const x = dx + (i % 2) * 801,
      y = Math.round(Math.floor(i / 2) * 217.5);
    const field = (a, b, c, h) => read(ocr, strip(x + a, y + b, c, h, { threshold: 207 }));
    const slot = { species: field(265, 277, 236, 48) };
    const male = count(x + 500, y + 284, 31, 30, (r, g, b) => b > 155 && r < 70 && g < 145);
    const female = count(x + 500, y + 284, 31, 30, (r, g, b) => r > 160 && g < 90 && b < 90);
    slot.gender = male > 100 ? 'M' : female > 100 ? 'F' : '';
    if (stats) {
      slot.points = [];
      for (let j = 0; j < 6; j++) {
        const a = x + (j >= 3 ? 351 : 0),
          b = y + 343 + 45 * (j % 3);
        const gauge = Math.round(count(a + 456, b - 2, 48, 4, orange) / 6);
        const value = read(ocr, strip(a + 504, b - 15, 37, 32, { threshold: 204 }), true);
        const plus = count(a + 305, b - 13, 100, 26, up);
        const minus = count(a + 305, b - 13, 100, 26, down);
        slot.points.push({ ...value, gauge, sign: plus > 18 ? 1 : minus > 18 ? -1 : 0 });
      }
    } else {
      slot.ability = field(274, 325, 308, 42);
      slot.item = field(274, 373, 308, 42);
      slot.moves = [281, 327, 371, 416].map(b => field(682, b, 234, 42));
    }
    slots.push(slot);
  }
  return { stats, slots };
}
