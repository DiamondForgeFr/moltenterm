// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD Jobs tab's search row, checked in pixels at every width of the preview (#2744). The summary bar holds the counts,
// the job search field and the track of where a job runs (All / this computer / GitHub). At each width the preview
// (frontend/preview, ?preview=cicd-jobs on invented data) is resized live, settled, and measured:
//
//   - OVERLAP: the search field's box and the track's box intersect (the track was drawn over the end of the field);
//   - SPILL: the field or the track leaves the summary bar's box;
//   - BAND: the first block's line is not where the page's own padding puts it under the bar (a hole between the
//     search row and the first block).
//
// Run (the preview server must be up: `task preview`, or `npx vite frontend/preview --port 7129`):
//   node scripts/moltenterm-jobs-toolbar-sweep.mjs --base http://localhost:7129 --from 320 --to 1400 --step 10
// Options: --base <url> (http://localhost:7129), --from/--to/--step (320, 1400, 10), --widths <px,px> (instead of the
// range), --theme dark|light, --lang en|fr (fr: the longest words). Exit code 1 when any width fails.

/* global console, process, document, getComputedStyle, URLSearchParams */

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

function widthsOf(args) {
  if (args.widths) {
    return String(args.widths)
      .split(",")
      .map((w) => Number(w));
  }
  const from = Number(args.from ?? 320);
  const to = Number(args.to ?? 1400);
  const step = Number(args.step ?? 10);
  const widths = [];
  for (let w = from; w <= to; w += step) {
    widths.push(w);
  }
  return widths;
}

// Runs in the page: the boxes of the bar, the field, the track and the first block, and the page's top padding.
function measure() {
  const box = (el) => {
    if (el == null) {
      return null;
    }
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, right: r.right, bottom: r.bottom };
  };
  const bar = document.querySelector('[data-testid="ci-jobs-summary"]');
  const field = bar?.querySelector(".df-search");
  const track = bar?.querySelector(".df-seg");
  const block = document.querySelector('[data-testid^="ci-jobs-block-"]');
  const room = block?.parentElement;
  return {
    bar: box(bar),
    field: box(field),
    track: box(track),
    block: box(block),
    room: box(room),
    roomPad: room ? parseFloat(getComputedStyle(room).paddingTop) : 0,
  };
}

function intersects(a, b) {
  return a.x < b.right - 0.5 && b.x < a.right - 0.5 && a.y < b.bottom - 0.5 && b.y < a.bottom - 0.5;
}

function inside(inner, outer) {
  return (
    inner.x >= outer.x - 0.5 &&
    inner.right <= outer.right + 0.5 &&
    inner.y >= outer.y - 0.5 &&
    inner.bottom <= outer.bottom + 0.5
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = args.base ?? "http://localhost:7129";
  const params = new URLSearchParams({ preview: "cicd-jobs", w: "fluid" });
  if (args.theme === "light") {
    params.set("theme", "light");
  }
  if (args.lang) {
    params.set("lang", String(args.lang));
  }
  const { page, close } = await launchHeadless({ dpr: 1 });
  const failures = [];
  try {
    const widths = widthsOf(args);
    await page.viewport(widths[0], 900);
    await page.open(`${base}/?${params}`);
    await page.untilReady('[data-testid="ci-jobs-summary"] .df-seg');
    for (const width of widths) {
      await page.viewport(width, 900);
      await page.settle(150);
      const m = await page.evaluate(`(${measure.toString()})()`);
      const problems = [];
      if (m.bar == null || m.field == null || m.track == null) {
        problems.push("the bar, the field or the track is missing");
      } else {
        if (intersects(m.field, m.track)) {
          problems.push(
            `OVERLAP field ${m.field.x.toFixed(1)}..${m.field.right.toFixed(1)} track ${m.track.x.toFixed(1)}..${m.track.right.toFixed(1)}`
          );
        }
        if (!inside(m.field, m.bar) || !inside(m.track, m.bar)) {
          problems.push("SPILL the field or the track leaves the bar");
        }
      }
      if (m.block != null && m.room != null && m.bar != null) {
        const gap = m.room.y - m.bar.bottom;
        if (Math.abs(gap) > 0.5) {
          problems.push(`BAND ${gap.toFixed(1)} px between the bar and the blocks' room`);
        }
      }
      if (problems.length > 0) {
        failures.push(width);
        console.log(`${width}px: ${problems.join("; ")}`);
      } else if (!args.quiet) {
        console.log(`${width}px: ok`);
      }
    }
  } finally {
    await close();
  }
  console.log(
    failures.length === 0 ? "every width passes" : `${failures.length} width(s) fail: ${failures.join(", ")}`
  );
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
