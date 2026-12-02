// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project view's Now and Project steps blocks, checked in pixels at every width of the preview (#2756). The preview
// (frontend/preview, ?preview=project-view on invented data, a gold build that succeeded with its Rebuild action, steps
// with a description and a failure, two agents) is resized live, settled, and measured:
//
//   - SPILL: something inside the Now or the Project steps block reaches past the block's box (an action run past
//     its right border);
//   - NAMELESS: a line of Now whose name is squeezed under 3 characters' width while it has a name.
//
// Run (the preview server must be up: `task preview`, or `npx vite frontend/preview --port 7129`):
//   node scripts/moltenterm-project-cards-sweep.mjs --base http://localhost:7129 --from 360 --to 1600 --step 10
// Options: --base <url> (http://localhost:7129), --from/--to/--step (360, 1600, 10), --widths <px,px> (instead of the
// range), --theme dark|light, --lang en|fr (fr, the default: the longest words). Exit code 1 when any width fails.

/* global console, process, document */

import { launchHeadless } from "./moltenterm-headless.mjs";

const MinNamePx = 21;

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
  const from = Number(args.from ?? 360);
  const to = Number(args.to ?? 1600);
  const step = Number(args.step ?? 10);
  const widths = [];
  for (let w = from; w <= to; w += step) {
    widths.push(w);
  }
  return widths;
}

// Runs in the page: for each watched block, how far its content reaches past the block's box, and the Now lines' names.
function measure(minName) {
  const out = { spills: [], nameless: [] };
  for (const id of ["project-now", "project-steps"]) {
    const body = document.querySelector(`[data-testid="${id}"]`);
    const block = body?.closest(".df-block");
    if (body == null || block == null) {
      continue;
    }
    const box = block.getBoundingClientRect();
    for (const el of body.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) {
        continue;
      }
      const over = Math.max(r.right - box.right, box.left - r.left);
      if (over > 0.5) {
        const what = el.getAttribute("data-testid") || el.textContent.trim().slice(0, 30) || el.tagName;
        out.spills.push(`${id}: "${what}" ${over.toFixed(1)} px out`);
        break;
      }
    }
  }
  for (const label of document.querySelectorAll('[data-testid="project-now"] [data-testid$="-label"]')) {
    const r = label.getBoundingClientRect();
    if (label.textContent.trim() !== "" && r.width < minName) {
      out.nameless.push(`${label.getAttribute("data-testid")} ${r.width.toFixed(1)} px`);
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = args.base ?? "http://localhost:7129";
  const params = new URLSearchParams({ preview: "project-view", w: "fluid", state: "idle", steps: "1", agents: "1" });
  params.set("lang", String(args.lang ?? "fr"));
  if (args.theme === "light") {
    params.set("theme", "light");
  }
  const { page, close } = await launchHeadless({ dpr: 1 });
  const failures = [];
  try {
    const widths = widthsOf(args);
    await page.viewport(widths[0], 1000);
    await page.open(`${base}/?${params}`);
    await page.untilReady('[data-testid="project-now"]');
    for (const width of widths) {
      await page.viewport(width, 1000);
      await page.settle(150);
      const m = await page.evaluate(`(${measure.toString()})(${MinNamePx})`);
      const problems = [
        ...m.spills.map((s) => `SPILL ${s}`),
        ...m.nameless.map((s) => `NAMELESS ${s}`),
      ];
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
