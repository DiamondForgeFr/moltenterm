// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Writes the font of the message field's marks (FR-CONV-003, #3159, #842): characters of the last private plane, each a blank
// as wide as a mark. A mark is one character of the field's text, so typing, undo, a selection, an input method and a delete
// treat it as one; what it stands for is drawn over the blank (composer-field.tsx). An image's marks are 256, all as wide. An
// agent's is as wide as its name: 80 widths, 2 px apart, and 16 characters of each, one per agent whose name is that wide. The
// first characters, the counts and the widths must match composer-marks.ts and .mt-composer-slot in composer.css:
// composer-marks.test.ts reads the file.
//
//   node scripts/moltenterm-mark-font.mjs            writes the font
//   node scripts/moltenterm-mark-font.mjs --check    fails when the file is not what this script writes

/* global process, Buffer, console */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const Target = join(
  dirname(fileURLToPath(import.meta.url)),
  "../frontend/moltenterm-shell/conversation/composer/composer-mark.ttf"
);
const First = 0x10f000;
const Count = 256;
// 1500 units at the field's 15 px: 100 units are a pixel, and a mark is 50 px wide.
const UnitsPerEm = 1500;
const Advance = 5000;
const AgentFirst = 0x10f100;
const AgentWidths = 80;
const AgentSlots = 16;
const AgentMin = 4400;
const AgentStep = 200;
const AgentMax = AgentMin + AgentStep * (AgentWidths - 1);
const Ascent = 1200;
const Descent = -300;
// The missing glyph, one glyph for each width of an agent's mark, then those of the images, which end the file since a run of
// glyphs of one width is written once there.
const ImageGlyph = 1 + AgentWidths;
const GlyphCount = ImageGlyph + Count;
const Family = "mt-mark";

const u8 = (...n) => Buffer.from(n);
const u16 = (...n) => Buffer.concat(n.map((v) => u8((v >> 8) & 0xff, v & 0xff)));
const u32 = (...n) =>
  Buffer.concat(
    n.map((v) => {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(v >>> 0);
      return b;
    })
  );

// The missing glyph is a small square, the only outline of the file: a font without any is refused by some readers.
function notdef() {
  const glyph = Buffer.concat([
    u16(1, 0, 0, 100, 100),
    u16(3, 0),
    u8(1, 1, 1, 1),
    u16(0, 0, 100, 0),
    u16(0, 100, 0, -100),
  ]);
  return glyph.length % 2 === 0 ? glyph : Buffer.concat([glyph, u8(0)]);
}

function cmap() {
  // The characters of an agent's mark come width by width, 16 times: each run of 80 is drawn by the same 80 glyphs.
  const runs = Array.from({ length: AgentSlots }, (_, i) => AgentFirst + i * AgentWidths);
  const groups = [
    u32(First, First + Count - 1, ImageGlyph),
    ...runs.map((first) => u32(first, first + AgentWidths - 1, 1)),
  ];
  const table = Buffer.concat([u16(12, 0), u32(16 + 12 * groups.length, 0, groups.length), ...groups]);
  const at = 4 + 8 * 2;
  return Buffer.concat([u16(0, 2), u16(0, 4), u32(at), u16(3, 10), u32(at), table]);
}

function nameTable() {
  const strings = [
    [0, "Copyright 2026, DiamondForge. AGPL-3.0-only."],
    [1, Family],
    [2, "Regular"],
    [3, `${Family} 1.0`],
    [4, Family],
    [5, "Version 1.0"],
    [6, Family],
  ];
  const records = [];
  const data = [];
  let offset = 0;
  for (const [id, text] of strings) {
    const bytes = Buffer.from(text, "utf16le").swap16();
    records.push(u16(3, 1, 0x409, id, bytes.length, offset));
    data.push(bytes);
    offset += bytes.length;
  }
  return Buffer.concat([u16(0, strings.length, 6 + 12 * strings.length), ...records, ...data]);
}

function os2() {
  return Buffer.concat([
    u16(4, Advance, 400, 5, 0),
    u16(750, 750, 0, 0, 750, 750, 0, 0, 75, 450, 0),
    Buffer.alloc(10),
    u32(0, 1 << 28, 0, 0),
    Buffer.from("DIFO", "ascii"),
    u16(0x40, 0xffff, 0xffff),
    u16(Ascent, Descent, 0, Ascent, -Descent),
    u32(0, 0),
    u16(700, 1000, 0, 0x20, 1),
  ]);
}

function buildFont() {
  const glyf = notdef();
  const metrics = [
    u16(Advance, 0),
    ...Array.from({ length: AgentWidths }, (_, i) => u16(AgentMin + AgentStep * i, 0)),
    u16(Advance, 0),
    u16(...Array.from({ length: Count - 1 }, () => 0)),
  ];
  const tables = {
    "OS/2": os2(),
    cmap: cmap(),
    glyf,
    head: Buffer.concat([
      u16(1, 0, 1, 0),
      u32(0, 0x5f0f3cf5),
      u16(3, UnitsPerEm),
      Buffer.alloc(16),
      u16(0, 0, 100, 100, 0, 8, 2, 0, 0),
    ]),
    hhea: Buffer.concat([u16(1, 0, Ascent, Descent, 0, AgentMax, 0, 0, 100, 1, 0, 0, 0, 0, 0, 0, 0, ImageGlyph + 1)]),
    hmtx: Buffer.concat(metrics),
    loca: Buffer.concat([u16(0), u16(...Array.from({ length: GlyphCount }, () => glyf.length / 2))]),
    maxp: Buffer.concat([u16(1, 0, GlyphCount, 4, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)]),
    name: nameTable(),
    post: Buffer.concat([u16(3, 0), u32(0), u16(-150, 75), u32(0, 0, 0, 0, 0)]),
  };
  const checksum = (data) => {
    let sum = 0;
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    for (let i = 0; i < padded.length; i += 4) {
      sum = (sum + padded.readUInt32BE(i)) >>> 0;
    }
    return sum;
  };
  const tags = Object.keys(tables).sort();
  const power = Math.floor(Math.log2(tags.length));
  const header = Buffer.concat([
    u32(0x00010000),
    u16(tags.length, 16 * 2 ** power, power, 16 * tags.length - 16 * 2 ** power),
  ]);
  let offset = header.length + 16 * tags.length;
  const records = [];
  const bodies = [];
  let headAt = 0;
  for (const tag of tags) {
    const data = tables[tag];
    if (tag === "head") {
      headAt = offset;
    }
    records.push(Buffer.concat([Buffer.from(tag, "ascii"), u32(checksum(data), offset, data.length)]));
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    bodies.push(padded);
    offset += padded.length;
  }
  const font = Buffer.concat([header, ...records, ...bodies]);
  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, headAt + 8);
  return font;
}

const font = buildFont();
if (!process.argv.includes("--check")) {
  writeFileSync(Target, font);
  console.log(`${Target}: ${font.length} bytes`);
} else if (!font.equals(readFileSync(Target))) {
  console.error("composer-mark.ttf is not what this script writes: run it again");
  process.exitCode = 1;
}
