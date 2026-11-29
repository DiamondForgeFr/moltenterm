// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Small PNG helpers for the scripts that compare renders (moltenterm-block-line-shots.mjs): crop, magnify without smoothing
// (each device pixel becomes a square of the same colour, so what is zoomed is the pixels the screen shows), and stack two
// images, one above the other, to compare a mockup with the app.

import { PNG } from "pngjs";

export function crop(png, x, y, width, height) {
  const out = new PNG({ width, height });
  PNG.bitblt(png, out, x, y, width, height, 0, 0);
  return out;
}

export function magnify(png, factor) {
  if (factor === 1) {
    return png;
  }
  const out = new PNG({ width: png.width * factor, height: png.height * factor });
  for (let y = 0; y < out.height; y++) {
    const sy = Math.floor(y / factor);
    for (let x = 0; x < out.width; x++) {
      const from = (sy * png.width + Math.floor(x / factor)) * 4;
      const to = (y * out.width + x) * 4;
      out.data[to] = png.data[from];
      out.data[to + 1] = png.data[from + 1];
      out.data[to + 2] = png.data[from + 2];
      out.data[to + 3] = png.data[from + 3];
    }
  }
  return out;
}

// The images one above the other, centred, on a strip of the given colour between them.
export function stack(images, gap = 8, background = [90, 90, 90, 255]) {
  const width = Math.max(...images.map((i) => i.width));
  const height = images.reduce((sum, i) => sum + i.height, 0) + gap * (images.length - 1);
  const out = new PNG({ width, height });
  for (let i = 0; i < out.data.length; i += 4) {
    out.data.set(background, i);
  }
  let y = 0;
  for (const image of images) {
    PNG.bitblt(image, out, 0, 0, image.width, image.height, Math.floor((width - image.width) / 2), y);
    y += image.height + gap;
  }
  return out;
}

export function encode(png) {
  return PNG.sync.write(png);
}
