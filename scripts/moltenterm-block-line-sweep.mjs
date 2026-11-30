// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The gutter of a block's line, checked in pixels (#2629). The line of a block (suite.tsx, BlockLine) cuts a rounded hole in
// the block's surface and border round each item on it (its box plus 3 px for the tile, 4 px for the others), and what is
// behind the block shows through. This script proves it at every width, as the developer drags a panel's edge:
//
//   - the preview server (frontend/preview, `task preview`) shows the companion dashboard or a settings page on invented data;
//   - one headless browser runs at each device scale asked (DPR 1 and 2), whose scale is real, never emulated: an emulated
//     scale lays out and snaps in CSS pixels, which is not what a high-density screen does;
//   - at each width the page is resized live (no reload: the way a panel is resized in the app), settled, and every block
//     on it is measured (--reload loads it afresh at each width instead);
//   - for each block, a strip across its top line (and its bottom line) is captured twice: as drawn, and with the block's
//     surface, border and line (the ::before of .df-block, .mt-cb and .df-pocket) hidden, which shows the page behind;
//   - a pixel of the gutter (the rounded box of an item grown by its clearance, less half a device pixel, and more than one
//     device pixel from the item's own anti-aliased edge) that is not the same in the two captures is a pixel of the block's
//     border or surface left in the hole: a LEAK, the check that fails the run;
//   - the gutter follows each item's rounded shape (#2636): a third capture with the cuts taken off shows where the block
//     paints, and a pixel of that paint cut away outside every item's rounded gutter (beyond the snap to the grid and the
//     anti-aliased edge) is an OVERCUT, the mark of a box drawn round two items instead of the union of their shapes;
//   - the gutter is also measured on the middle of each side of each item, as the distance from the item to the first
//     pixel of the block. It must be the clearance, plus at most a device pixel for the snap to the pixel grid and one more
//     for a partly covered pixel: a wider gutter is reported (WIDE), and a narrower one by more than a device pixel (NARROW).
//   - the block rises from its host (#2675): its fill and the ground behind it (the first painted ancestor, its see-through
//     layers composed) must differ by at least MinRise on some channel, the block the lighter; a host painted in the block's
//     colour, or above it, hides the gutter and the block's top (FLAT).
//
// Run (the preview server must be up, from a build for a long run, since the dev server reloads the page when a file
// changes: `node_modules/.bin/vite build --config frontend/preview/vite.config.ts --outDir <dir>`, then
// `node_modules/.bin/vite preview --config frontend/preview/vite.config.ts --outDir <dir> --port 7130`):
//   node scripts/moltenterm-block-line-sweep.mjs --surface companion --base http://localhost:7130 --from 320 --to 900 --dpr 1,2
//   node scripts/moltenterm-block-line-sweep.mjs --surface settings --section appearance --theme light --step 7
//   node scripts/moltenterm-block-line-sweep.mjs --surface companion --query "arrange=1&usage=attached" (the edit mode, #2666)
//   node scripts/moltenterm-block-line-sweep.mjs --surface page --page "preview=manage-contexts" --widths 1200 (any host)
// Options: --base <url> (http://localhost:7129), --step <px> (1), --widths <px,px> (instead of the range), --reload,
// --theme dark|light, --glow (keeps the turning light in), --height <px> (the page's height, 5200) with --scroll <px>
// (scrolls the page's scroller by that much, a fraction too), --out <dir> (failing strips are written there as PNG),
// --stop <n> (stop after n failing widths), --quiet. Exit code 1 when any width fails.

/* global console, process, document, getComputedStyle */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { launchHeadless } from "./moltenterm-headless.mjs";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) {
      continue;
    }
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next == null || next.startsWith("--")) {
      args[key] = true;
    } else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

const Args = parseArgs(process.argv.slice(2));
const Base = String(Args.base ?? "http://localhost:7129");
const Surface = String(Args.surface ?? "companion");
const Section = String(Args.section ?? "appearance");
const Theme = String(Args.theme ?? "dark");
const From = Number(Args.from ?? 320);
const To = Number(Args.to ?? 900);
const Step = Number(Args.step ?? 1);
const Widths = Args.widths
  ? String(Args.widths).split(",").map(Number)
  : Array.from({ length: Math.floor((To - From) / Step) + 1 }, (_, i) => From + i * Step);
const Dprs = String(Args.dpr ?? "1,2")
  .split(",")
  .map(Number);
const OutDir = Args.out ? String(Args.out) : null;
const StopAfter = Number(Args.stop ?? Infinity);
const Quiet = Args.quiet === true;

// A pixel differs when a channel moves by more than this (a stable render gives the same pixels twice, so 0 would do).
const Threshold = 2;
const Height = Number(Args.height ?? 5200);

// --reload loads the page afresh at each width instead of resizing the one page, which is the other way a block meets a
// width: its first layout, not a change of size.
const Reload = Args.reload === true;
// More of the preview's own parameters for the companion, such as the edit mode: --query "arrange=1&usage=attached".
const Query = typeof Args.query === "string" ? `&${Args.query.replace(/^&/, "")}` : "";

const Surfaces = {
  companion: {
    url: (width) => `${Base}/?preview=companion-dashboard&theme=${Theme}&w=${width}${Query}`,
    ready: '[data-testid="companion-frame"] .mt-cb',
    viewport: [1000, Height],
    async resize(page, width) {
      await page.viewport(1000, Height);
      await page.evaluate(`document.querySelector('[data-testid="companion-frame"]').style.width = "${width}px"`);
    },
  },
  settings: {
    url: () => `${Base}/?preview=block-surfaces&surface=settings&section=${Section}&theme=${Theme}`,
    ready: ".df-block",
    viewport: (width) => [width, Height],
    async resize(page, width) {
      await page.viewport(width, Height);
    },
  },
  // Any preview page that hosts blocks, resized like a window: a dialog, a sheet, the Project view (#2675).
  page: {
    url: () => `${Base}/?${String(Args.page ?? "preview=manage-contexts").replace(/^\?/, "")}&theme=${Theme}`,
    ready: ".df-block, .mt-cb",
    viewport: (width) => [width, Height],
    async resize(page, width) {
      await page.viewport(width, Height);
    },
  },
};

// The least a block's fill rises over its host's ground, on its most different channel (0-255): Settings' step is 9 in the
// dark theme and 15 in the light one (#2675).
const MinRise = 6;

// Runs in the page: each block's fill and the ground behind it, composed over the first opaque ancestor.
function risesInPage() {
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) {
      return [0, 0, 0, 0];
    }
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return [p[0], p[1], p[2], p[3] ?? 1];
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const out = [];
  for (const block of document.querySelectorAll(".df-block, .mt-cb")) {
    const r = block.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || getComputedStyle(block).display === "none") {
      continue;
    }
    const layers = [];
    for (let e = block.parentElement; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c[3] > 0) {
        layers.push(c);
        if (c[3] >= 1) {
          break;
        }
      }
    }
    let ground = [255, 255, 255, 1];
    for (const c of layers.reverse()) {
      ground = over(c, ground);
    }
    const fill = over(parse(getComputedStyle(block, "::before").backgroundColor), ground);
    const rise = Math.max(...[0, 1, 2].map((i) => fill[i] - ground[i]));
    const chip = block.querySelector(":scope > .df-pocket .df-chip-text, :scope > .df-pocket [class*='chip']");
    out.push({
      label: (chip?.textContent ?? block.getAttribute("aria-label") ?? "").trim().slice(0, 28),
      rise: Math.round(rise),
      fill: fill.slice(0, 3).map(Math.round).join(","),
      ground: ground.slice(0, 3).map(Math.round).join(","),
    });
  }
  return out;
}

// Runs in the page: every block with its items (the boxes on its lines and its tile), in the viewport's CSS pixels.
function measureInPage() {
  const px = (v) => Number.parseFloat(v) || 0;
  const flat = (line) =>
    Array.from(line.children).flatMap((el) => (getComputedStyle(el).display === "contents" ? flat(el) : [el]));
  const blocks = [];
  for (const block of document.querySelectorAll(".df-block, .mt-cb")) {
    const r = block.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || getComputedStyle(block).display === "none") {
      continue;
    }
    const items = [];
    const add = (el, clear, kind) => {
      const b = el.getBoundingClientRect();
      if (b.width === 0 && b.height === 0) {
        return;
      }
      const radius = Math.min(px(getComputedStyle(el).borderTopLeftRadius), b.width / 2, b.height / 2);
      items.push({
        x: b.left,
        y: b.top,
        w: b.width,
        h: b.height,
        r: radius,
        clear,
        kind,
        tag: el.className.toString().slice(0, 24),
      });
    };
    const lines = [];
    for (const line of block.querySelectorAll(":scope > .df-pocket")) {
      const lr = line.getBoundingClientRect();
      lines.push({ bottom: line.classList.contains("df-pocket-bottom"), y: lr.top, h: lr.height });
      for (const el of flat(line)) {
        add(el, 4, line.classList.contains("df-pocket-bottom") ? "bottom" : "line");
      }
    }
    for (const el of block.querySelectorAll(":scope > .df-icon-tile")) {
      add(el, 3, "tile");
    }
    const chip = block.querySelector(":scope > .df-pocket .df-chip-text, :scope > .df-pocket [class*='chip']");
    blocks.push({
      label: (chip?.textContent ?? block.getAttribute("aria-label") ?? "").trim().slice(0, 28),
      rect: { x: r.left, y: r.top, w: r.width, h: r.height },
      lines,
      items,
    });
  }
  return blocks;
}

// The signed distance, in CSS pixels, from a point to an item's rounded box: negative inside it.
function distance(px, py, it) {
  const cx = it.x + it.w / 2;
  const cy = it.y + it.h / 2;
  const qx = Math.abs(px - cx) - (it.w / 2 - it.r);
  const qy = Math.abs(py - cy) - (it.h / 2 - it.r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - it.r;
}

function differs(a, b, i, j) {
  const o = (j * a.width + i) * 4;
  return (
    Math.abs(a.data[o] - b.data[o]) > Threshold ||
    Math.abs(a.data[o + 1] - b.data[o + 1]) > Threshold ||
    Math.abs(a.data[o + 2] - b.data[o + 2]) > Threshold
  );
}

// The leaks of one strip: pixels of the gutter where the block's border or surface still shows.
function leaksIn(normal, ref, clip, dpr, items) {
  const leaks = [];
  for (const it of items) {
    const reach = it.clear + 1;
    const i0 = Math.max(0, Math.floor((it.x - reach - clip.x) * dpr));
    const i1 = Math.min(normal.width - 1, Math.ceil((it.x + it.w + reach - clip.x) * dpr));
    const j0 = Math.max(0, Math.floor((it.y - reach - clip.y) * dpr));
    const j1 = Math.min(normal.height - 1, Math.ceil((it.y + it.h + reach - clip.y) * dpr));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = distance(clip.x + (i + 0.5) / dpr, clip.y + (j + 0.5) / dpr, it);
        // Not the item itself, nor the device pixel round its edge: the item's own anti-aliased edge is blended a
        // few levels differently over a surface than over the page, which is not the block's border showing.
        if (d <= 1 / dpr || d > it.clear - 0.5 / dpr) {
          continue;
        }
        if (differs(normal, ref, i, j)) {
          leaks.push({ i, j, x: clip.x + (i + 0.5) / dpr, y: clip.y + (j + 0.5) / dpr, item: it });
        }
      }
    }
  }
  return leaks;
}

// The distance from a point to the gutter's own shape round an item, as the block cuts it (line-geometry.ts, holeOf): the
// item's rounded box grown by its clearance, except that a corner of the grown box beyond the block's edge stays square
// (the side border is cut straight through there). The grown box's edges are snapped outward to the device-pixel grid
// before they are compared with the block's, as holeOf does. Negative inside the gutter's shape.
function holeDistance(px, py, it, block, dpr) {
  const right = px > it.x + it.w / 2;
  const below = py > it.y + it.h / 2;
  const up = (v) => Math.ceil(v * dpr - 1e-6) / dpr;
  const down = (v) => Math.floor(v * dpr + 1e-6) / dpr;
  const beyond =
    (right ? up(it.x + it.w + it.clear) >= block.x + block.w : down(it.x - it.clear) <= block.x) ||
    (below ? up(it.y + it.h + it.clear) >= block.y + block.h : down(it.y - it.clear) <= block.y);
  if (!beyond) {
    return distance(px, py, it) - it.clear;
  }
  const qx = Math.abs(px - (it.x + it.w / 2)) - it.w / 2;
  const qy = Math.abs(py - (it.y + it.h / 2)) - it.h / 2;
  return Math.max(qx, qy) - it.clear;
}

// The overcuts of one strip (#2636): pixels of the block's paint (the uncut capture differs from the page behind) that
// lie outside every item's rounded gutter, beyond the snap to the grid and the anti-aliased edge, but are cut anyway. A
// gutter drawn as a box round two items, instead of the union of their rounded shapes, cuts the block's surface at the
// corners between them and fails here. The surface that shows outside the rounded corners is what is expected.
function overcutsIn(normal, ref, uncut, clip, dpr, items, block) {
  const over = [];
  const slack = 2 / dpr + 0.5;
  for (const it of items) {
    const reach = it.clear + 4;
    const i0 = Math.max(0, Math.floor((it.x - reach - clip.x) * dpr));
    const i1 = Math.min(normal.width - 1, Math.ceil((it.x + it.w + reach - clip.x) * dpr));
    const j0 = Math.max(0, Math.floor((it.y - reach - clip.y) * dpr));
    const j1 = Math.min(normal.height - 1, Math.ceil((it.y + it.h + reach - clip.y) * dpr));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const x = clip.x + (i + 0.5) / dpr;
        const y = clip.y + (j + 0.5) / dpr;
        if (x < block.x || x > block.x + block.w || y < block.y || y > block.y + block.h) {
          continue;
        }
        if (items.some((other) => holeDistance(x, y, other, block, dpr) <= slack)) {
          continue;
        }
        if (differs(uncut, ref, i, j) && !differs(normal, ref, i, j)) {
          over.push({ i, j, x, y, item: it });
        }
      }
    }
  }
  return over;
}

// The gutter on one side of an item: the distance to the first pixel of the block, scanned along the middle of the side.
function gutterOf(normal, ref, clip, dpr, it, side) {
  const horizontal = side === "left" || side === "right";
  const mid = horizontal ? it.y + it.h / 2 : it.x + it.w / 2;
  const span = it.clear + 3;
  let best = Infinity;
  for (const off of [-0.5, 0.5]) {
    const lane = Math.floor(((horizontal ? mid - clip.y : mid - clip.x) + off) * dpr);
    const laneMax = (horizontal ? normal.height : normal.width) - 1;
    if (lane < 0 || lane > laneMax) {
      continue;
    }
    const edge = side === "right" ? it.x + it.w : side === "left" ? it.x : side === "bottom" ? it.y + it.h : it.y;
    const origin = horizontal ? clip.x : clip.y;
    const limit = (horizontal ? normal.width : normal.height) - 1;
    const forward = side === "right" || side === "bottom";
    let k = forward ? Math.ceil((edge - origin) * dpr - 1e-6) : Math.floor((edge - origin) * dpr + 1e-6) - 1;
    for (; k >= 0 && k <= limit; k += forward ? 1 : -1) {
      const dist = forward ? origin + k / dpr - edge : edge - (origin + (k + 1) / dpr);
      if (dist > span) {
        break;
      }
      const i = horizontal ? k : lane;
      const j = horizontal ? lane : k;
      if (differs(normal, ref, i, j)) {
        best = Math.min(best, Math.max(dist, 0));
        break;
      }
    }
  }
  return best === Infinity ? null : best;
}

function stripsOf(block, viewportWidth) {
  const x0 = Math.max(0, Math.floor(block.rect.x) - 26);
  const x1 = Math.min(viewportWidth, Math.ceil(block.rect.x + block.rect.w) + 8);
  const strips = [];
  const lines = block.lines.length > 0 ? block.lines : [];
  for (const line of lines) {
    const mid = line.y + line.h / 2;
    if (mid + 26 <= 0 || mid - 26 >= Height) {
      continue;
    }
    const y0 = Math.max(0, Math.floor(mid - 26));
    strips.push({ clip: { x: x0, y: y0, width: x1 - x0, height: Math.ceil(mid + 26) - y0 }, bottom: line.bottom });
  }
  const tile = block.items.find((i) => i.kind === "tile");
  if (!lines.some((l) => !l.bottom) && tile != null && tile.y + tile.h + 10 > 0 && tile.y - 10 < Height) {
    const y0 = Math.max(0, Math.floor(tile.y - 10));
    strips.push({
      clip: { x: x0, y: y0, width: Math.min(x1 - x0, 120), height: Math.ceil(tile.y + tile.h + 10) - y0 },
      bottom: false,
    });
  }
  return strips;
}

// --glow keeps the turning light (at rest, on the top-right corner of a working agent's block) in the page as drawn and
// takes it out of the reference, so a pixel of it left in a gutter, or across a bar, counts as a LEAK like the border's.
const GlowOn = Args.glow === true;
const NoGlow = ".df-glow{display:none!important}";
const HideBlockPaint =
  ".df-block::before,.mt-cb::before,.df-pocket::before{display:none!important}" + (GlowOn ? NoGlow : "");
// The block's paint with no gutter cut out of it: where it differs from the page behind, the block paints something, and
// a pixel of it cut outside every item's rounded gutter is an OVERCUT (#2636).
const UncutBlockPaint =
  ".df-block::before,.mt-cb::before,.df-pocket::before{clip-path:none!important}" + (GlowOn ? NoGlow : "");
const Still =
  "*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}" +
  (GlowOn ? "" : NoGlow);

async function openAt(page, surface, width) {
  const [vw, vh] = typeof surface.viewport === "function" ? surface.viewport(width) : surface.viewport;
  await page.viewport(vw, vh);
  await page.open(surface.url(width));
  await page.evaluate(
    `(() => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(Still)}; document.head.appendChild(s); })()`
  );
  await page.untilReady(surface.ready);
}

async function checkWidth(page, width, dpr, state) {
  if (Reload) {
    await openAt(page, state.surface, width);
  } else {
    await state.surface.resize(page, width);
  }
  await page.settle();
  if (Args.scroll != null && Args.scroll !== true) {
    // Scrolls the page's scroller by a fraction of a pixel, which moves the blocks without resizing any of them.
    await page.evaluate(`(async () => {
            let el = document.querySelector(".df-block, .mt-cb");
            while (el && !(el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
            if (el) el.scrollTop = ${Number(Args.scroll)};
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        })()`);
  }
  // The page is measured, captured as drawn and with the block's paint hidden, then measured again: a page that moved
  // meanwhile (it keeps settling for a while after a load) gives strips cut from two states, so it is taken again.
  let strips;
  let normals;
  let refs;
  let uncuts;
  for (let attempt = 1; ; attempt++) {
    const blocks = await page.evaluate(`(${measureInPage.toString()})()`);
    const viewportWidth = await page.evaluate("document.documentElement.clientWidth");
    strips = [];
    for (const block of blocks) {
      for (const strip of stripsOf(block, viewportWidth)) {
        const items = block.items.filter(
          (it) =>
            it.x + it.w + 10 > strip.clip.x &&
            it.x - 10 < strip.clip.x + strip.clip.width &&
            it.y + it.h + 10 > strip.clip.y &&
            it.y - 10 < strip.clip.y + strip.clip.height
        );
        strips.push({ block, strip, items });
      }
    }
    normals = [];
    for (const s of strips) {
      normals.push(await page.capture(s.strip.clip));
    }
    await page.evaluate(
      `(() => { const s = document.createElement("style"); s.id = "mt-sweep-ref"; s.textContent = ${JSON.stringify(HideBlockPaint)}; document.head.appendChild(s); })()`
    );
    refs = [];
    for (const s of strips) {
      refs.push(await page.capture(s.strip.clip));
    }
    await page.evaluate(`document.getElementById("mt-sweep-ref")?.remove()`);
    await page.evaluate(
      `(() => { const s = document.createElement("style"); s.id = "mt-sweep-uncut"; s.textContent = ${JSON.stringify(UncutBlockPaint)}; document.head.appendChild(s); })()`
    );
    uncuts = [];
    for (const s of strips) {
      uncuts.push(await page.capture(s.strip.clip));
    }
    await page.evaluate(`document.getElementById("mt-sweep-uncut")?.remove()`);
    const again = await page.evaluate(`(${measureInPage.toString()})()`);
    if (JSON.stringify(again) === JSON.stringify(blocks)) {
      break;
    }
    if (attempt === 5) {
      throw new Error(`the page keeps moving at ${width} px (${dpr}x): it never settled`);
    }
    await page.settle(400);
  }

  const problems = [];
  const gutters = [];
  for (const b of await page.evaluate(`(${risesInPage.toString()})()`)) {
    if (b.rise < MinRise) {
      problems.push({ kind: "FLAT", block: b.label, rise: b.rise, fill: b.fill, ground: b.ground });
    }
  }
  strips.forEach((s, n) => {
    const normal = normals[n];
    const ref = refs[n];
    if (normal.width !== Math.round(s.strip.clip.width * dpr)) {
      throw new Error(`a ${s.strip.clip.width} px strip came back ${normal.width} px wide at ${dpr}x`);
    }
    const leaks = leaksIn(normal, ref, s.strip.clip, dpr, s.items);
    if (leaks.length > 0) {
      const first = leaks[0];
      const xs = leaks.map((l) => l.x);
      const ys = leaks.map((l) => l.y);
      const it = first.item;
      problems.push({
        kind: "LEAK",
        block: s.block.label,
        part: s.strip.bottom ? "bottom" : "top",
        count: leaks.length,
        at: `x ${Math.min(...xs).toFixed(2)}..${Math.max(...xs).toFixed(2)} y ${Math.min(...ys).toFixed(2)}..${Math.max(...ys).toFixed(2)}`,
        item: `${it.kind}:${it.tag} box ${it.x.toFixed(2)},${it.y.toFixed(2)} ${it.w.toFixed(2)}x${it.h.toFixed(2)}`,
        strip: n,
      });
    }
    const overcuts = overcutsIn(normal, ref, uncuts[n], s.strip.clip, dpr, s.items, s.block.rect);
    if (overcuts.length > 0) {
      const xs = overcuts.map((l) => l.x);
      const ys = overcuts.map((l) => l.y);
      const it = overcuts[0].item;
      problems.push({
        kind: "OVERCUT",
        block: s.block.label,
        part: s.strip.bottom ? "bottom" : "top",
        count: overcuts.length,
        at: `x ${Math.min(...xs).toFixed(2)}..${Math.max(...xs).toFixed(2)} y ${Math.min(...ys).toFixed(2)}..${Math.max(...ys).toFixed(2)}`,
        item: `${it.kind}:${it.tag} box ${it.x.toFixed(2)},${it.y.toFixed(2)} ${it.w.toFixed(2)}x${it.h.toFixed(2)}`,
        strip: n,
      });
    }
    for (const it of s.items) {
      for (const side of ["left", "right", "top", "bottom"]) {
        const g = gutterOf(normal, ref, s.strip.clip, dpr, it, side);
        if (g == null) {
          continue;
        }
        gutters.push({ clear: it.clear, g, side, kind: it.kind });
        // A boundary pixel that the edge only partly covers counts as the block's: on a curve it reads up to a
        // device pixel short, which is why a narrow gutter is measured here with that tolerance, and strictly by LEAK.
        if (g < it.clear - 1 / dpr - 1e-6) {
          problems.push({
            kind: "NARROW",
            block: s.block.label,
            part: s.strip.bottom ? "bottom" : "top",
            item: `${it.kind}:${it.tag}`,
            side,
            gutter: g.toFixed(3),
            strip: n,
          });
        } else if (g > it.clear + 1.5 / dpr + 1e-6) {
          problems.push({
            kind: "WIDE",
            block: s.block.label,
            part: s.strip.bottom ? "bottom" : "top",
            item: `${it.kind}:${it.tag}`,
            side,
            gutter: g.toFixed(3),
            strip: n,
          });
        }
      }
    }
  });
  if (problems.length > 0 && OutDir) {
    mkdirSync(OutDir, { recursive: true });
    for (const p of problems.filter((q) => q.strip != null).slice(0, 3)) {
      const key = `${Surface}-${Theme}-w${width}-x${dpr}-${p.kind}-${p.strip}`;
      writeFileSync(join(OutDir, `${key}-normal.png`), PNG.sync.write(normals[p.strip]));
      writeFileSync(join(OutDir, `${key}-ref.png`), PNG.sync.write(refs[p.strip]));
    }
  }
  return { problems, gutters, strips: strips.length };
}

async function main() {
  const surface = Surfaces[Surface];
  if (surface == null) {
    throw new Error(`--surface is one of ${Object.keys(Surfaces).join(", ")}`);
  }
  const failing = new Map();
  const range = { min: {}, max: {} };
  let checked = 0;
  let strips = 0;
  for (const dpr of Dprs) {
    const browser = await launchHeadless({ dpr });
    const { page } = browser;
    try {
      await openAt(page, surface, Widths[0]);
      const scale = await page.evaluate("devicePixelRatio");
      if (scale !== dpr) {
        throw new Error(`the page runs at ${scale}x, not ${dpr}x`);
      }
      const state = { surface };
      for (const w of Widths) {
        const result = await checkWidth(page, w, dpr, state);
        checked++;
        strips += result.strips;
        for (const g of result.gutters) {
          const key = `${g.kind}/${g.clear}`;
          range.min[key] = Math.min(range.min[key] ?? Infinity, g.g);
          range.max[key] = Math.max(range.max[key] ?? 0, g.g);
        }
        if (result.problems.length > 0) {
          failing.set(`${w}@${dpr}x`, result.problems);
          if (!Quiet) {
            const kinds = [...new Set(result.problems.map((p) => p.kind))].join(",");
            console.log(`FAIL ${Surface} ${Theme} ${w}px ${dpr}x: ${result.problems.length} (${kinds})`);
            for (const p of result.problems.slice(0, 6)) {
              console.log(`    ${JSON.stringify(p)}`);
            }
          }
          if (failing.size >= StopAfter) {
            break;
          }
        }
      }
    } finally {
      await browser.close();
    }
    if (failing.size >= StopAfter) {
      break;
    }
  }
  const covered = Args.widths ? `widths ${Args.widths}` : `${From}-${To} px step ${Step}`;
  console.log(
    `\n${Surface} ${Theme}: ${checked} width x DPR checked (${covered}, DPR ${Dprs.join("/")}), ${strips} strips`
  );
  console.log(
    `gutters seen (min..max px): ${Object.keys(range.min)
      .map((k) => `${k} ${range.min[k].toFixed(2)}..${range.max[k].toFixed(2)}`)
      .join(", ")}`
  );
  console.log(
    failing.size === 0
      ? "PASS: no border or surface pixel in any gutter, every gutter within its clearance, every block rising from its host"
      : `FAIL: ${failing.size} width x DPR with a problem`
  );
  if (failing.size > 0) {
    const byKind = {};
    for (const list of failing.values()) {
      for (const p of list) {
        byKind[p.kind] = (byKind[p.kind] ?? 0) + 1;
      }
    }
    console.log(`problems by kind: ${JSON.stringify(byKind)}`);
    console.log(`failing: ${[...failing.keys()].slice(0, 80).join(" ")}${failing.size > 80 ? " ..." : ""}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
