#!/usr/bin/env node
// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the entry chunk is made of, and what loading a part of the app on demand would take out of it (#2829, the
// 1.0.1 performance audit). Run after `npm run build:prod`, from the checkout's root:
//
//   node scripts/perf/bundle-sources.mjs [--json out.json]
//
// 1. Bytes of the entry chunk (the script index.html loads) per source, through its source map, grouped by area:
//    `npm:<package>`, `mt:<folder of frontend/moltenterm-shell>`, `wave-app:<folder>`, `wave-view:<view>`.
// 2. The static import graph from frontend/wave.ts (type-only imports and import() left out; an npm package is one
//    node whose edges are its package.json dependencies), and for each candidate the entry bytes no longer reachable
//    once every static import of it is cut: the most a lazy chunk of it would take out of the entry. A part that the
//    sidebar or another always-loaded module still needs stays, so the real gain is at most this number.

/* global console, process, Buffer */

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const Root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const Front = path.join(Root, "frontend");
const Dist = path.join(Root, "dist", "frontend");
const require = createRequire(path.join(Root, "package.json"));

// tsconfig.json paths that do not map @/x to frontend/x.
const Aliases = { "@/store/": "app/store/", "@/view/": "app/view/", "@/element/": "app/element/", "@/shadcn/": "app/shadcn/" };

// Candidates for a lazy chunk: folders (every module under them) and single modules or packages.
const Candidates = {
    "views.ts: every MoltenTerm view it registers": { viewsOnly: true },
    "mission (Mission, CI/CD, pipeline)": { dirs: ["moltenterm-shell/mission"] },
    reviews: { dirs: ["moltenterm-shell/reviews"] },
    review: { dirs: ["moltenterm-shell/review"] },
    "view360 (360 view)": { dirs: ["moltenterm-shell/view360"] },
    "boss (Brokk)": { dirs: ["moltenterm-shell/boss"] },
    companion: { dirs: ["moltenterm-shell/companion"] },
    browser: { dirs: ["moltenterm-shell/browser"] },
    project: { dirs: ["moltenterm-shell/project"] },
    "onboarding (MoltenTerm's)": { dirs: ["moltenterm-onboarding"] },
    "Wave onboarding": { dirs: ["app/onboarding"] },
    "Wave app builder": { dirs: ["builder"] },
    "Wave AI panel": { dirs: ["app/aipanel"] },
    "Wave preview view (files, CSV, images)": { dirs: ["app/view/preview"] },
    "Wave vdom, tsunami, sysinfo, processviewer, waveai, aifilediff": {
        dirs: ["app/view/vdom", "app/view/tsunami", "app/view/sysinfo", "app/view/processviewer", "app/view/waveai", "app/view/aifilediff"],
    },
    "markdown (react-markdown, highlight.js, parse5)": { files: ["app/element/markdown.tsx", "moltenterm-shell/boss/brokk-markdown.tsx"] },
    "css-tree (tab backgrounds, vdom)": { files: ["npm:css-tree"] },
    "xterm WebGL addon": { files: ["npm:@xterm/addon-webgl"] },
    "combined: mission, reviews, review, companion, browser, project, sessions, morph-design, onboarding, preview, builder, markdown, css-tree":
        {
            dirs: [
                "moltenterm-shell/mission",
                "moltenterm-shell/reviews",
                "moltenterm-shell/review",
                "moltenterm-shell/companion",
                "moltenterm-shell/browser",
                "moltenterm-shell/project",
                "moltenterm-shell/sessions",
                "moltenterm-shell/morph-design",
                "moltenterm-onboarding",
                "app/view/preview",
                "builder",
            ],
            files: ["app/element/markdown.tsx", "moltenterm-shell/boss/brokk-markdown.tsx", "npm:css-tree"],
        },
};

function npmName(spec) {
    const p = spec.split("/");
    return spec.startsWith("@") ? `${p[0]}/${p[1]}` : p[0];
}

function area(source) {
    if (source == null) return "(unmapped)";
    const s = source.replace(/\\/g, "/");
    const nm = s.lastIndexOf("node_modules/");
    if (nm >= 0) return "npm:" + npmName(s.slice(nm + "node_modules/".length));
    const p = s.replace(/^(\.\.\/)+/, "").split("/");
    if (p[0] !== "frontend") return "other:" + p.slice(0, 2).join("/");
    if (p[1] === "moltenterm-shell") return "mt:" + (p.length > 3 ? p[2] : "(root)");
    if (p[1] === "app" && p[2] === "view") return "wave-view:" + p[3];
    if (p[1] === "app") return "wave-app:" + (p.length > 3 ? p[2] : "(root)");
    return "frontend:" + p[1];
}

// The key a source of the map has in the import graph: an absolute path, or npm:<package>.
function graphKey(source) {
    const s = source.replace(/\\/g, "/");
    const nm = s.lastIndexOf("node_modules/");
    if (nm >= 0) return "npm:" + npmName(s.slice(nm + "node_modules/".length));
    return path.join(Root, s.replace(/^(\.\.\/)+/, ""));
}

function entryChunk() {
    const html = fs.readFileSync(path.join(Dist, "index.html"), "utf8");
    const m = html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"/);
    if (!m) throw new Error("no module script in dist/frontend/index.html: build the frontend first (npm run build:prod)");
    return path.join(Dist, m[1]);
}

function attribute(chunk) {
    const { SourceMapConsumer } = require("source-map-js");
    const code = fs.readFileSync(chunk, "utf8");
    const consumer = new SourceMapConsumer(JSON.parse(fs.readFileSync(chunk + ".map", "utf8")));
    const lines = code.split("\n");
    const segs = [];
    consumer.eachMapping((m) => segs.push(m), null, SourceMapConsumer.GENERATED_ORDER);
    const areas = new Map();
    const sources = new Map();
    for (let i = 0; i < segs.length; i++) {
        const m = segs[i];
        const next = segs[i + 1];
        const line = lines[m.generatedLine - 1] ?? "";
        const end = next && next.generatedLine === m.generatedLine ? next.generatedColumn : line.length;
        const n = Buffer.byteLength(line.slice(m.generatedColumn, end));
        const a = area(m.source);
        areas.set(a, (areas.get(a) ?? 0) + n);
        if (m.source) sources.set(m.source, (sources.get(m.source) ?? 0) + n);
    }
    return { totalBytes: Buffer.byteLength(code), areas, sources };
}

const Exts = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".css", ".scss", ".json"];
function resolveFile(base) {
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
    for (const e of Exts) if (fs.existsSync(base + e)) return base + e;
    for (const e of Exts) if (fs.existsSync(path.join(base, "index" + e))) return path.join(base, "index" + e);
    return null;
}

function resolveSpec(fromFile, rawSpec) {
    const spec = rawSpec.split("?")[0];
    if (spec.startsWith(".")) return resolveFile(path.resolve(path.dirname(fromFile), spec));
    for (const [a, to] of Object.entries(Aliases)) {
        if (spec.startsWith(a)) return resolveFile(path.join(Front, to + spec.slice(a.length)));
    }
    if (spec.startsWith("@/")) return resolveFile(path.join(Front, spec.slice(2)));
    if (spec.startsWith("node:") || spec === "electron") return null;
    return "npm:" + npmName(spec);
}

const ImportRe =
    /^\s*import\s+(type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|^\s*export\s+(type\s+)?[\s\S]*?\s+from\s+["']([^"']+)["']/gm;
const TypeOnlyClause = /^\{\s*(type\s+[\w$]+\s*(as\s+[\w$]+)?\s*,?\s*)+\}$/;
const Graph = new Map();
function edgesOf(node) {
    if (Graph.has(node)) return Graph.get(node);
    const out = [];
    Graph.set(node, out);
    if (node.startsWith("npm:")) {
        const pj = path.join(Root, "node_modules", node.slice(4), "package.json");
        if (fs.existsSync(pj)) {
            for (const d of Object.keys(JSON.parse(fs.readFileSync(pj, "utf8")).dependencies ?? {})) out.push("npm:" + d);
        }
        return out;
    }
    if (!/\.(ts|tsx|js|jsx|mjs)$/.test(node)) return out;
    for (const m of fs.readFileSync(node, "utf8").matchAll(ImportRe)) {
        if (m[1] || m[5] || TypeOnlyClause.test(m[2] ?? "")) continue;
        const r = resolveSpec(node, m[3] || m[4] || m[6]);
        if (r) out.push(r);
    }
    return out;
}

function reach(isCut) {
    const seen = new Set();
    const stack = [path.join(Front, "wave.ts")];
    while (stack.length) {
        const f = stack.pop();
        if (seen.has(f)) continue;
        seen.add(f);
        for (const t of edgesOf(f)) if (!isCut(f, t)) stack.push(t);
    }
    return seen;
}

function main() {
    const args = process.argv.slice(2);
    const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;
    const chunk = entryChunk();
    const { totalBytes, areas, sources } = attribute(chunk);
    const bytes = new Map();
    for (const [s, n] of sources) bytes.set(graphKey(s), (bytes.get(graphKey(s)) ?? 0) + n);
    const bytesOf = (nodes) => [...nodes].reduce((a, f) => a + (bytes.get(f) ?? 0), 0);
    const mb = (n) => (n / 1e6).toFixed(3);

    console.log(`entry ${path.relative(Root, chunk)}: ${mb(totalBytes)} MB`);
    const areaRows = [...areas.entries()].sort((a, b) => b[1] - a[1]);
    for (const [a, n] of areaRows.slice(0, 40)) console.log(`${mb(n).padStart(8)}  ${a}`);

    const all = reach(() => false);
    console.log(`\nreachable from frontend/wave.ts: ${mb(bytesOf(all))} MB of the entry's mapped bytes`);
    const viewsFile = path.join(Front, "moltenterm-shell", "views.ts");
    const results = {};
    console.log("most a lazy chunk would take out of the entry (every static import of it cut):");
    for (const [name, c] of Object.entries(Candidates)) {
        const dirs = (c.dirs ?? []).map((d) => path.join(Front, d) + path.sep);
        const files = new Set((c.files ?? []).map((f) => (f.startsWith("npm:") ? f : path.join(Front, f))));
        const inCandidate = (t) => files.has(t) || dirs.some((d) => t.startsWith(d));
        const isCut = c.viewsOnly
            ? (from, t) => from === viewsFile && !t.startsWith("npm:")
            : (from, t) => inCandidate(t) && !inCandidate(from);
        const kept = reach(isCut);
        const gone = [...all].filter((f) => !kept.has(f));
        results[name] = { bytes: bytesOf(gone), modules: gone.length };
        console.log(`${mb(bytesOf(gone)).padStart(8)} MB  ${String(gone.length).padStart(4)} modules  ${name}`);
    }
    if (jsonOut) {
        fs.writeFileSync(
            jsonOut,
            JSON.stringify({ entry: path.relative(Root, chunk), totalBytes, areas: Object.fromEntries(areaRows), lazyUpperBound: results }, null, 1)
        );
    }
}

main();
