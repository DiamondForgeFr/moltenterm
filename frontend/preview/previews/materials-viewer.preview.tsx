// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Materials section with its viewer (FR-MAT-019, #3004) on invented materials: the list of rows and the viewer of the
// selected one, in each kind a viewer draws. The preview server has no backend, so this file stands in for it with two
// shims: `fetch` answers the file reads and the preview capabilities from the table below, and the addresses a frame or a
// picture is given become inline documents. ?frame=page|image|pdf|markdown|data|link|card picks the material that stands
// first (and so selected), ?width= the section's width in px, ?height= its height, ?lang=fr French, ?theme=light the
// light theme. ?search=1 draws the library's header with the search field of FR-MAT-018 (#3003), and ?steps= drives it
// (see driveSearch).

import { useEffect, useState } from "react";
import { I18nModel, t } from "../../moltenterm-shell/i18n/i18n";
import type { Material, MaterialsView } from "../../moltenterm-shell/library/materials-model";
import { MaterialsSection } from "../../moltenterm-shell/library/materials-section";

import "../../moltenterm-shell/library/library.css";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const params = new URLSearchParams(globalThis.location?.search);
const language = params.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
if (params.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const Project = "/work/example-project";
const WorkFolder = `${Project}/.molten/work/2969-work-folder-in-materials`;
const KeptFolder = "/data/materials/example-project/items";

type Fixture = { text?: string; html?: string; svg?: string; size?: [number, number] };

const PageHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;padding:22px;font:13px/1.45 system-ui,sans-serif;color:#1d2330;background:#f6f4ef}
h1{margin:0 0 4px;font-size:18px}p{margin:0 0 14px;color:#5a6172}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.card{padding:10px 12px;border-radius:8px;background:#fff;box-shadow:0 1px 3px #0002}
.card b{display:block;margin-bottom:6px}.bar{height:6px;margin:4px 0;border-radius:3px;background:#d9d5ca}
.bar.on{background:#c9632d;width:60%}#ran{margin-top:14px;font-size:11px;color:#2d7a4f}
</style></head><body><h1>Mockup: grouping by ticket</h1><p>A page an agent wrote, shown where it is.</p>
<div class="grid"><div class="card"><b>#2969</b><div class="bar on"></div><div class="bar"></div></div>
<div class="card"><b>#2964</b><div class="bar on"></div><div class="bar"></div></div>
<div class="card"><b>#2952</b><div class="bar on"></div><div class="bar"></div></div></div>
<div id="ran"></div><script>document.getElementById("ran").textContent="Its own script ran inside the frame."</script>
</body></html>`;

const MarkdownText = `---
title: Draft notes
---

# Draft SRS: work folder of the agents

## 1. Scope

- AC18: the folder is \`.molten/work/<ticket>/\`
- ignored by git
- [ ] review with the team

A link to [the plan](https://example.com/plan) and a picture: ![architecture sketch](https://example.com/sketch.png)

| Part | State |
| ---- | ----- |
| Viewer | draft |
| Search | later |

\`\`\`
molten material add notes.md --ticket 2969
\`\`\`

<script>alert("never runs")</script>
`;

const JsonText = JSON.stringify(
    {
        materials: [
            { title: "Mockup", ticket: 2969, kind: "page", pinned: false },
            { title: "Capture", ticket: 2969, kind: "image", pinned: true },
        ],
        total: 2,
        generated: true,
        note: null,
    },
    null,
    2
);

function pageSvg(width: number, height: number): string {
    const bars = Array.from({ length: 6 }, (_, i) => {
        const h = 90 + ((i * 53) % 220);
        return `<rect x="${120 + i * 190}" y="${520 - h}" width="120" height="${h}" rx="6" fill="#c9632d" opacity="${0.45 + i * 0.09}"/>`;
    }).join("");
    return (
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
        `<rect width="100%" height="100%" fill="#f4f1ea"/><rect x="60" y="50" width="${width - 120}" height="${height - 100}" rx="14" fill="#fff"/>` +
        `<text x="120" y="130" font-family="sans-serif" font-size="34" fill="#1d2330">Capture: groups by ticket</text>` +
        `<line x1="100" y1="520" x2="${width - 100}" y2="520" stroke="#cfc9bb"/>${bars}</svg>`
    );
}

const Files: Record<string, Fixture> = {
    [`${KeptFolder}/page/v1/mockup.html`]: { html: PageHtml },
    [`${KeptFolder}/image/v1/capture.png`]: { svg: pageSvg(1440, 900), size: [1440, 900] },
    [`${KeptFolder}/pdf/v1/report.pdf`]: { html: "pdf" },
    [`${KeptFolder}/notes/v1/srs-draft.md`]: { text: MarkdownText },
    [`${WorkFolder}/fixtures.json`]: { text: JsonText },
};

const Now = Date.now();
const Minute = 60 * 1000;

const TicketTitles: Record<number, string> = {
    2969: "Work folder of the agents in Materials",
    2964: "SRS draft: the agents' work folder",
    2952: "Cost badge per view",
};

function material(over: Partial<Material> & Pick<Material, "id" | "title" | "kind">, minutesAgo: number): Material {
    const at = Now - minutesAgo * Minute;
    return {
        project: "example-project",
        source: "work",
        created: at,
        updated: at,
        ...over,
    };
}

function kept(name: string, folder: string, size: number, minutesAgo: number) {
    return {
        copy: "kept",
        copypath: `${KeptFolder}/${folder}/v1/${name}`,
        size,
        versions: [{ n: 1, at: Now - minutesAgo * Minute, size }],
    };
}

const Materials: Record<string, Material> = {
    page: material(
        {
            id: "m-page",
            title: "Mockup: grouping by ticket",
            kind: "page",
            agent: "Arthur",
            ticket: 2969,
            tickettitle: TicketTitles[2969],
            workfolder: "2969-work-folder-in-materials",
            original: `${WorkFolder}/mockup.html`,
            originalname: "mockup.html",
            ...kept("mockup.html", "page", 38_912, 12),
        },
        12
    ),
    image: material(
        {
            id: "m-image",
            title: "Capture: groups by ticket",
            kind: "image",
            source: "published",
            agent: "Arthur",
            ticket: 2969,
            tickettitle: TicketTitles[2969],
            workfolder: "2969-work-folder-in-materials",
            ...kept("capture.png", "image", 214_000, 25),
        },
        25
    ),
    pdf: material(
        {
            id: "m-pdf",
            title: "Test report: cost badge per view",
            kind: "pdf",
            source: "named",
            agent: "Basile",
            ticket: 2952,
            tickettitle: TicketTitles[2952],
            workfolder: "2952-cost-badge",
            originalname: "report.pdf",
            ...kept("report.pdf", "pdf", 219_136, 41),
        },
        41
    ),
    markdown: material(
        {
            id: "m-markdown",
            title: "Draft SRS: work folder",
            kind: "text",
            agent: "Margot",
            ticket: 2964,
            tickettitle: TicketTitles[2964],
            tags: ["group by ticket", "work folder"],
            workfolder: "2964-srs-draft",
            originalname: "srs-draft.md",
            ...kept("srs-draft.md", "notes", 4_100, 55),
        },
        55
    ),
    data: material(
        {
            id: "m-data",
            title: "fixtures.json",
            kind: "text",
            agent: "Arthur",
            ticket: 2969,
            tickettitle: TicketTitles[2969],
            index: {
                version: 1,
                lead: "Fixtures of the work folder: materials grouped by ticket, then by day.",
                terms: "fixtures work folder materials grouped ticket day",
            },
            workfolder: "2969-work-folder-in-materials",
            original: `${WorkFolder}/fixtures.json`,
            originalname: "fixtures.json",
            size: 6_300,
        },
        70
    ),
    link: material(
        {
            id: "m-link",
            title: "Plan for version 1.3",
            kind: "link",
            source: "named",
            agent: "Basile",
            link: "https://claude.example/artifacts/plan-1-3",
        },
        90
    ),
    card: material(
        {
            id: "m-card",
            title: "Quarterly plan.docx",
            kind: "document",
            source: "brought",
            originalname: "quarterly-plan.docx",
            original: `${Project}/quarterly-plan.docx`,
            size: 48_000,
        },
        130
    ),
};

function view(first: string): MaterialsView {
    const list = Object.entries(Materials).map(([key, m]) =>
        key === first ? { ...m, created: Now - Minute, updated: Now } : m
    );
    list.forEach((m) => {
        if (m.id === Materials[first]?.id && m.versions) {
            m.versions = m.versions.map((v) => ({ ...v, at: Now - Minute }));
        }
    });
    return {
        project: { key: "example-project", folder: Project, name: "example-project" },
        materials: list,
        workfiles: 0,
    };
}

// ---------- The stand-in for the backend ----------

const Tokens = new Map<string, { path: string; kind: string }>();

function hexToken(n: number): string {
    return n.toString(16).padStart(64, "0");
}

function pdfPage(page: number): string {
    return (
        `<!doctype html><body style="margin:0;display:grid;place-items:center;height:100vh;background:#ececec">` +
        `<div style="width:62%;max-width:420px;aspect-ratio:1/1.35;background:#fff;box-shadow:0 2px 8px #0003;padding:28px;box-sizing:border-box;font:11px sans-serif;color:#222">` +
        `<div style="font-size:15px;margin-bottom:12px">Test report: cost badge per view</div>` +
        Array.from(
            { length: 14 },
            (_, i) => `<div style="height:5px;margin:7px 0;background:#ddd;width:${i % 4 === 3 ? 60 : 100}%"></div>`
        ).join("") +
        `<div style="margin-top:18px;color:#888">Page ${page} (stand-in for the native PDF viewer)</div></div></body>`
    );
}

function installBackendShims() {
    const nativeFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/wave/preview-resource")) {
            if (init?.method === "POST" && !/preview-resource\/[a-f0-9]{64}/.test(url)) {
                const body = JSON.parse(String(init.body));
                const token = hexToken(Tokens.size + 1);
                Tokens.set(token, {
                    path: String(body.path).replace(/^wsh:\/\/local\//, ""),
                    kind: body.kind ?? "pdf",
                });
                return new Response(JSON.stringify({ token }), { status: 200 });
            }
            return new Response(null, { status: 204 });
        }
        if (url.includes("/wave/stream-local-file")) {
            const path = new URL(url, globalThis.location.href).searchParams.get("path") ?? "";
            const text = Files[path]?.text;
            if (text == null) {
                return new Response(null, { status: 404 });
            }
            return new Response(text, { status: 200 });
        }
        return nativeFetch(input, init);
    };
    // React sets an image's address twice: as an attribute when it builds the element, then as the `src` property when
    // it mounts it, so both are answered.
    const frameSource = (value: string): string => {
        const token = /preview-resource\/([a-f0-9]{64})/.exec(value)?.[1];
        const lease = token ? Tokens.get(token) : null;
        if (lease == null) {
            return value;
        }
        const page = Number(/page=(\d+)/.exec(value)?.[1] ?? "1");
        const html = lease.kind === "page" ? Files[lease.path]?.html : pdfPage(page);
        return `data:text/html;charset=utf-8,${encodeURIComponent(html ?? "")}`;
    };
    const imageSource = (value: string): string => {
        if (!value.includes("/wave/stream-local-file")) {
            return value;
        }
        const path = new URL(value, globalThis.location.href).searchParams.get("path") ?? "";
        const svg = Files[path]?.svg;
        return svg != null ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : value;
    };
    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name: string, value: string) {
        if (name === "src" && typeof value === "string") {
            if (this instanceof HTMLIFrameElement) {
                value = frameSource(value);
            } else if (this instanceof HTMLImageElement) {
                value = imageSource(value);
            }
        }
        return setAttribute.call(this, name, value);
    };
    const imageSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
    Object.defineProperty(HTMLImageElement.prototype, "src", {
        ...imageSrc,
        set(value: string) {
            imageSrc.set.call(this, imageSource(String(value)));
        },
    });
}

installBackendShims();

const nextFrames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

// ?steps=t:agent:|k:Enter|t:group drives the search field as a person would (FR-MAT-018): `t:` types the whole text of the
// field, `k:` presses a key, `b` leaves the field. With ?search=1 the library's header, and the field in it, is drawn.
async function driveSearch(steps: string) {
    const field = () => document.querySelector<HTMLInputElement>('[data-testid="library-search"]');
    for (let i = 0; i < 100 && field() == null; i++) {
        await nextFrames();
    }
    const input = field();
    if (input == null) {
        return;
    }
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    for (const step of steps.split("|").filter(Boolean)) {
        const live = field() ?? input;
        if (step === "b") {
            live.blur();
        } else if (step.startsWith("t:")) {
            live.focus();
            set.call(live, step.slice(2));
            live.dispatchEvent(new Event("input", { bubbles: true }));
        } else if (step.startsWith("k:")) {
            live.focus();
            live.dispatchEvent(new KeyboardEvent("keydown", { key: step.slice(2), bubbles: true, cancelable: true }));
        }
        await nextFrames();
    }
    document.documentElement.dataset.searchDriven = "done";
}

export function MaterialsViewerPreview() {
    const frame = params.get("frame") ?? "page";
    const width = Number(params.get("width") ?? 1180);
    const height = Number(params.get("height") ?? 640);
    const withSearch = params.get("search") === "1";
    const steps = params.get("steps") ?? "";
    const [slot, setSlot] = useState<HTMLElement>(null);
    useEffect(() => {
        if (withSearch && steps) {
            void driveSearch(steps);
        }
    }, [withSearch, steps]);
    return (
        <div
            className="relative"
            style={{ width, height, transform: "translateZ(0)", ["--mt-lib-fg-3" as string]: "var(--mt-text-3)" }}
            data-testid="materials-viewer-preview"
        >
            <section className="mt-lib-cont h-full" style={{ background: "var(--mt-surface-0)" }}>
                {withSearch ? (
                    <div className="mt-lib-head">
                        <div className="min-w-0">
                            <h3>{t("library.sections.materials.title")}</h3>
                            <p>{t("library.sections.materials.sub")}</p>
                        </div>
                        <div ref={setSlot} className="mt-mat-search-slot" />
                    </div>
                ) : null}
                <div className="mt-lib-body">
                    <MaterialsSection view={view(frame)} failed={false} searchSlot={slot} />
                </div>
            </section>
        </div>
    );
}
