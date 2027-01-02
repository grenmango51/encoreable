import { recognizer, raster, readCards, videoRaster } from './ocr.mjs';
import { scanner } from './scan.mjs';

let canvas, context, scan, ready, video;
async function load() {
  importScripts('tesseract-core-simd-lstm.js');
  const response = await fetch('eng.traineddata');
  if (!response.ok) throw new Error('English recognition data is missing.');
  return recognizer(await self.TesseractCore(), new Uint8Array(await response.arrayBuffer()));
}

self.onmessage = async ({ data: { id, bitmap, time, layout, reset, crop } }) => {
  try {
    const ocr = await (ready ??= load());
    if (reset) {
      scan = scanner(ocr, layout);
      video = videoRaster();
    }
    const [x, y, w, h] = crop || [0, 0, bitmap.width, bitmap.height];
    const height = time == null ? 1080 : 720;
    const width = Math.round((w / h) * height);
    if (width < height * 1.52 || width > height * 2.7)
      throw new Error('Use landscape gameplay or crop to the game screen.');
    if (canvas?.width !== width || canvas?.height !== height) {
      canvas = new OffscreenCanvas(width, height);
      context = canvas.getContext('2d', { willReadFrequently: true });
    }
    context.drawImage(bitmap, x, y, w, h, 0, 0, width, height);
    const frame = (time != null && !crop ? video : raster)(
      context.getImageData(0, 0, width, height).data,
      width,
      height,
    );
    frame.sourceHeight = h;
    self.postMessage({ id, result: time == null ? readCards(frame, ocr) : scan(frame, time) });
  } catch (e) {
    self.postMessage({ id, error: e.message });
  } finally {
    bitmap.close();
  }
};
