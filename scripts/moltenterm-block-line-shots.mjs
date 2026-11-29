// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pictures of a pull request that changes the section blocks' line (#2629), taken in the preview server on invented data
// with a headless shell (no window, no focus stolen):
//
//   surfaces   every surface that draws blocks, dark and light: the companion, the Project view, Settings, the workspace
//              sheet, a dialog body, the bookmark popover. `--prefix before|after` names the files.
//   crops      the line's details, magnified (each device pixel a 3 px square), the validated mockup above and the app below:
//              the tile and the label chip, both ends of the action bar, the milestone tabs with each tab chosen in turn,
//              the bottom "Show all" bar, a hovered bar button, and the tile and bar end at a few awkward widths.
//
// node scripts/moltenterm-block-line-shots.mjs surfaces --base http://localhost:7130 --prefix after --out <dir>
// node scripts/moltenterm-block-line-shots.mjs crops --base http://localhost:7130 --mockup <mockup-2629.html> --out <dir>
// Options: --dpr <n> (2, the density of the developer's screen), --only <name,name>.

/* global console, process */

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PNG } from "pngjs";
import { launchHeadless } from "./moltenterm-headless.mjs";
import { encode, magnify, stack } from "./moltenterm-png.mjs";

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) {
      args._.push(argv[i]);
      continue;
    }
    const next = argv[i + 1];
    if (next == null || next.startsWith("--")) {
      args[argv[i].slice(2)] = true;
    } else {
      args[argv[i].slice(2)] = next;
      i++;
    }
  }
  return args;
}

const Args = parseArgs(process.argv.slice(2));
const Command = Args._[0];
const Base = String(Args.base ?? "http://localhost:7130");
const Out = resolve(String(Args.out ?? "."));
const Dpr = Number(Args.dpr ?? 2);
const Only = Args.only ? String(Args.only).split(",") : null;
const Magnify = 3;

const Still =
  "*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}.df-glow{display:none!important}";

const Themes = ["dark", "light"];

// One entry per surface: the page, the viewport, and the element the picture is cut to (the viewport when none).
const Surfaces = [
  {
    name: "companion",
    url: (theme) => `/?preview=companion-dashboard&theme=${theme}&w=820`,
    viewport: [1000, 1900],
    clip: '[data-testid="companion-frame"]',
    pad: 24,
  },
  {
    name: "project",
    url: (theme) => `/?preview=project-view&theme=${theme}&w=1100`,
    viewport: [1200, 1300],
    clip: '[data-testid="project-view-preview"]',
    pad: 8,
  },
  {
    name: "settings-appearance",
    url: (theme) => `/?preview=block-surfaces&surface=settings&section=appearance&theme=${theme}`,
    viewport: [1100, 900],
  },
  {
    name: "settings-general",
    url: (theme) => `/?preview=block-surfaces&surface=settings&section=general&theme=${theme}`,
    viewport: [1100, 900],
  },
  {
    name: "settings",
    url: (theme) => `/?preview=block-surfaces&surface=workspace&theme=${theme}`,
    viewport: [1000, 1100],
  },
  {
    name: "dialog",
    url: (theme) => `/?preview=block-surfaces&surface=hooks&theme=${theme}`,
    viewport: [1000, 760],
  },
  {
    name: "bookmark",
    url: (theme) => `/?preview=block-surfaces&surface=bookmark&theme=${theme}`,
    viewport: [900, 760],
    clip: ".molten-bm-popover",
    pad: 24,
  },
];

async function settled(page, url, [width, height]) {
  await page.viewport(width, height);
  await page.open(Base + url);
  await page.evaluate(
    `(() => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(Still)}; document.head.appendChild(s); })()`
  );
  await page.untilReady(".df-block, .mt-cb");
}

function rectOfSelector(page, selector) {
  return page.evaluate(`(() => {
        const e = document.querySelector(${JSON.stringify(selector)});
        if (!e) return null;
        const r = e.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height };
    })()`);
}

async function shoot(page, rect, viewport) {
  const x = Math.max(0, Math.floor(rect.x));
  const y = Math.max(0, Math.floor(rect.y));
  const right = Math.min(viewport[0], Math.ceil(rect.x + rect.w));
  const bottom = Math.min(viewport[1], Math.ceil(rect.y + rect.h));
  return page.captureBuffer({ x, y, width: right - x, height: bottom - y });
}

async function surfaces() {
  mkdirSync(Out, { recursive: true });
  const prefix = String(Args.prefix ?? "after");
  const browser = await launchHeadless({ dpr: Dpr });
  try {
    for (const surface of Surfaces) {
      if (Only && !Only.includes(surface.name)) {
        continue;
      }
      for (const theme of Themes) {
        await settled(browser.page, surface.url(theme), surface.viewport);
        // Under the preview server's own header bar, 44 px tall.
        let rect = { x: 0, y: 44, w: surface.viewport[0], h: surface.viewport[1] - 44 };
        if (surface.clip) {
          const found = await rectOfSelector(browser.page, surface.clip);
          if (found == null) {
            throw new Error(`${surface.name}: no ${surface.clip}`);
          }
          const pad = surface.pad ?? 0;
          rect = { x: found.x - pad, y: found.y - pad, w: found.w + 2 * pad, h: found.h + 2 * pad };
        }
        const file = join(Out, `2629-${prefix}-${surface.name}-${theme}.png`);
        writeFileSync(file, await shoot(browser.page, rect, surface.viewport));
        console.log(file);
      }
    }
  } finally {
    await browser.close();
  }
}

// A function that runs in the page: the box of the first element matching one of the selectors inside the block whose
// label contains the text, or of the block itself. The app and the mockup name things differently, so each side
// passes its own selectors.
function boxScript(label, blockSel, labelSel, partSels) {
  return `(() => {
        const blocks = Array.from(document.querySelectorAll(${JSON.stringify(blockSel)}));
        const block = blocks.find((b) => (b.querySelector(${JSON.stringify(labelSel)})?.textContent ?? "").toLowerCase().includes(${JSON.stringify(label.toLowerCase())}));
        if (!block) return null;
        const rect = (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
        const parts = {};
        for (const [name, sel] of Object.entries(${JSON.stringify(partSels)})) {
            const e = block.querySelector(sel);
            parts[name] = e ? rect(e) : null;
        }
        return { block: rect(block), parts };
    })()`;
}

function union(...rects) {
  const list = rects.filter(Boolean);
  const x0 = Math.min(...list.map((r) => r.x));
  const y0 = Math.min(...list.map((r) => r.y));
  const x1 = Math.max(...list.map((r) => r.x + r.w));
  const y1 = Math.max(...list.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function grow(r, left, top = left, right = left, bottom = top) {
  return { x: r.x - left, y: r.y - top, w: r.w + left + right, h: r.h + top + bottom };
}

// The picture of a region, cut from a screenshot of the page, magnified.
async function picture(page, rect, viewport) {
  const buf = await shoot(page, rect, viewport);
  return magnify(PNG.sync.read(buf), Magnify);
}

const AppParts = {
  tile: ".mt-cb-tile, .df-icon-tile",
  chip: ".mt-cb-chip, .df-chip",
  bar: ".df-bar",
  tabs: ".df-bar-tabs",
};
const MockupParts = { tile: ".tile", chip: ".chip", bar: ".tools" };
const AppBlock = ".mt-cb, .df-block";
const AppLabel = ".mt-cb-chip, .df-chip";

async function openApp(browser, url, viewport) {
  await settled(browser.page, url, viewport);
}

async function openMockup(browser, viewport) {
  const page = browser.page;
  await page.viewport(viewport[0], viewport[1]);
  await page.open(pathToFileURL(resolve(String(Args.mockup))).href);
  await page.evaluate(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => r())))`);
}

async function boxes(page, side, label) {
  const script =
    side === "app"
      ? boxScript(label, AppBlock, AppLabel, AppParts)
      : boxScript(label, ".comp .blk", ".chip", MockupParts);
  const found = await page.evaluate(script);
  if (found == null) {
    throw new Error(`no ${side} block called ${label}`);
  }
  return found;
}

function save(name, png) {
  mkdirSync(Out, { recursive: true });
  const file = join(Out, `2629-crop-${name}.png`);
  writeFileSync(file, encode(png));
  console.log(file);
}

function wanted(name) {
  return !Only || Only.includes(name);
}

async function crops() {
  const viewportApp = [1000, 1900];
  const viewportMockup = [940, 2400];
  const mock = await launchHeadless({ dpr: Dpr });
  const app = await launchHeadless({ dpr: Dpr });
  try {
    await openMockup(mock, viewportMockup);
    await openApp(app, "/?preview=companion-dashboard&w=820&files=29", viewportApp);

    if (wanted("tile-chip")) {
      const m = await boxes(mock.page, "mockup", "Jalons");
      const a = await boxes(app.page, "app", "Milestones");
      save(
        "tile-chip",
        stack([
          await picture(mock.page, grow(union(m.parts.tile, m.parts.chip), 14, 12), viewportMockup),
          await picture(app.page, grow(union(a.parts.tile, a.parts.chip), 14, 12), viewportApp),
        ])
      );
    }

    if (wanted("bar-ends")) {
      const m = await boxes(mock.page, "mockup", "Agent principal");
      const a = await boxes(app.page, "app", "Main agent");
      const ends = async (page, found, viewport) => {
        const bar = found.parts.bar;
        const right = found.block.x + found.block.w;
        const left = await picture(page, { x: bar.x - 24, y: bar.y - 12, w: 70, h: bar.h + 24 }, viewport);
        const end = await picture(page, { x: right - 56, y: bar.y - 12, w: 70, h: bar.h + 24 }, viewport);
        return [left, end];
      };
      const [ml, mr] = await ends(mock.page, m, viewportMockup);
      const [al, ar] = await ends(app.page, a, viewportApp);
      save("bar-left", stack([ml, al]));
      save("bar-right", stack([mr, ar]));
    }

    if (wanted("show-all")) {
      const m = await mock.page.evaluate(
        boxScript("Fichiers modifiés", ".comp .blk", ".chip", { bar: ".foot .tools" })
      );
      const a = await app.page.evaluate(
        boxScript("Files changed", AppBlock, AppLabel, { bar: ".df-pocket-bottom .df-bar" })
      );
      if (m?.parts.bar == null || a?.parts.bar == null) {
        throw new Error("no bottom bar on the companion's Files changed block at this width");
      }
      const region = (f) => ({
        x: f.parts.bar.x - 120,
        y: f.parts.bar.y - 70,
        w: f.block.x + f.block.w - (f.parts.bar.x - 120) + 14,
        h: f.parts.bar.h + 100,
      });
      save(
        "show-all",
        stack([await picture(mock.page, region(m), viewportMockup), await picture(app.page, region(a), viewportApp)])
      );
    }

    if (wanted("hover")) {
      const m = await boxes(mock.page, "mockup", "Agent principal");
      const a = await boxes(app.page, "app", "Main agent");
      const first = await app.page.evaluate(
        `(() => { const b = document.querySelector(".mt-cb .df-bar .df-bar-btn, .mt-cb .df-bar > button"); const r = b.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`
      );
      await app.page.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: first.x + first.w / 2,
        y: first.y + first.h / 2,
      });
      await app.page.evaluate("new Promise((r) => setTimeout(r, 200))");
      const bar = a.parts.bar;
      const mbar = m.parts.bar;
      save(
        "bar-hover",
        stack([
          await picture(mock.page, grow(mbar, 10), viewportMockup),
          await picture(app.page, grow(bar, 10), viewportApp),
        ])
      );
      await app.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
    }
  } finally {
    await mock.close();
    await app.close();
  }

  if (wanted("tabs")) {
    await tabs();
  }
  if (wanted("awkward")) {
    await awkward();
  }
}

async function tabs() {
  const viewportApp = [1400, 900];
  const viewportMockup = [940, 2400];
  const mock = await launchHeadless({ dpr: Dpr });
  const app = await launchHeadless({ dpr: Dpr });
  try {
    await openMockup(mock, viewportMockup);
    for (const [index, number] of [
      [0, 2],
      [1, 3],
      [2, 4],
    ]) {
      await mock.page.evaluate(
        `(() => { const tabs = document.querySelectorAll(".tools.tabs > span"); tabs.forEach((t, i) => t.classList.toggle("on", i === ${index})); })()`
      );
      await settled(app.page, `/?preview=companion-tasks&frame=main&chosen=${number}`, viewportApp);
      // The preview's own header bar covers the top of the page: move the frame down under it.
      await app.page.evaluate(
        `(() => { document.querySelector('[data-testid="companion-tasks-preview"]').style.marginTop = "80px"; })()`
      );
      await app.page.settle();
      const m = await boxes(mock.page, "mockup", "Jalons");
      const a = await boxes(app.page, "app", "Milestones");
      save(
        `tabs-${index + 1}`,
        stack([
          await picture(mock.page, grow(m.parts.bar, 14, 12), viewportMockup),
          await picture(app.page, grow(a.parts.tabs, 14, 12), viewportApp),
        ])
      );
    }
  } finally {
    await mock.close();
    await app.close();
  }
}

// The tile and the bar's end of the main agent's block at widths that put the block on a fraction of a pixel.
async function awkward() {
  const widths = String(Args.widths ?? "333,457,701,703")
    .split(",")
    .map(Number);
  const viewport = [1000, 1900];
  const app = await launchHeadless({ dpr: Dpr });
  try {
    await settled(app.page, "/?preview=companion-dashboard&w=700", viewport);
    for (const width of widths) {
      await app.page.evaluate(`document.querySelector('[data-testid="companion-frame"]').style.width = "${width}px"`);
      await app.page.settle();
      const found = await boxes(app.page, "app", "Main agent");
      const right = found.block.x + found.block.w;
      const bar = found.parts.bar;
      const left = await picture(app.page, grow(union(found.parts.tile, found.parts.chip), 14, 12), viewport);
      const end = await picture(app.page, { x: right - 120, y: bar.y - 12, w: 134, h: bar.h + 24 }, viewport);
      save(`width-${width}`, stack([left, end]));
    }
  } finally {
    await app.close();
  }
}

const Commands = { surfaces, crops };
if (Commands[Command] == null) {
  console.error(`usage: moltenterm-block-line-shots.mjs <${Object.keys(Commands).join("|")}> [options]`);
  process.exit(2);
}
Commands[Command]().catch((err) => {
  console.error(err);
  process.exit(1);
});
