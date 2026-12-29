// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The viewer's information column (FR-MAT-020, mockup #2969 frames R3 and R4) on invented materials: a Markdown file with its
// ticket, its about line, keywords and text; a PDF with no title for its ticket and no about line; a file refused for a
// possible secret, which has no first block; a link, which has no text. The keywords are edited for real, against a
// registry of the page's own. ?lang=fr shows French, ?theme=light the light theme, ?width=320 a narrow column, ?editing=1
// opens the keyword field of the first column with a letter typed, so its proposals show.

import { useEffect, useMemo, useRef, useState } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { MaterialInfo, MaterialInfoToggle, type MaterialInfoCalls } from "../../moltenterm-shell/library/material-info";
import { projectKeywords } from "../../moltenterm-shell/library/materials-metadata";
import type { Material } from "../../moltenterm-shell/library/materials-model";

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
const Width = Number(params.get("width")) || 420;
const Editing = params.get("editing") === "1";

const Day = Date.UTC(2026, 11, 15, 16, 12);

const Samples: Material[] = [
    {
        id: "mk0000000001",
        project: "demo",
        title: "Sign-in audit",
        kind: "text",
        source: "work",
        agent: "Arthur",
        original: "/work/2969-work-folder-in-materials/sign-in-audit.md",
        copy: "kept",
        size: 38000,
        versions: [{ n: 1, at: Day, size: 38000 }],
        ticket: 2969,
        tickettitle: "Work folder in Materials",
        about: "Contrast and spacing issues of the sign-in page.",
        tags: ["audit", "sign-in", "contrast"],
        index: { version: 1, words: 4812, headings: 7, lead: "Audit of the sign-in page" },
        created: Day,
        updated: Day,
    },
    {
        id: "mk0000000002",
        project: "demo",
        title: "Cost badge test report",
        kind: "pdf",
        source: "named",
        agent: "Basile",
        original: "/work/2952/cost-badge-report.pdf",
        copy: "kept",
        size: 214000,
        versions: [{ n: 1, at: Day - 3_600_000, size: 214000 }],
        ticket: 2952,
        tags: ["test", "cost"],
        index: { version: 1, words: 1230, pages: 6, lead: "Test report: cost badge" },
        created: Day,
        updated: Day,
    },
    {
        id: "mk0000000003",
        project: "demo",
        title: "Deployment notes",
        kind: "text",
        source: "declared",
        agent: "Arthur",
        original: "/work/misc/deployment-notes.md",
        copy: "secret",
        size: 1200,
        tags: ["private-words"],
        about: "A line that must never show.",
        index: { version: 1, words: 90, lead: "Leaked credentials" },
        created: Day,
        updated: Day,
    },
    {
        id: "mk0000000004",
        project: "demo",
        title: "Version 1.3 plan",
        kind: "link",
        source: "published",
        agent: "Arthur",
        link: "https://docs.example.test/plan",
        size: 0,
        ticket: 2877,
        tickettitle: "PDF previews in the library",
        tags: ["plan"],
        created: Day,
        updated: Day,
    },
];

const SampleText = [
    "Audit of the sign-in page",
    "",
    "The contrast of the sign-in button is too low on the dark theme.",
    "",
    "Findings",
    "- the label wraps at 320 px",
    "- the error line has no icon",
].join("\n");

function useRegistry() {
    const [materials, setMaterials] = useState<Material[]>(Samples);
    const calls: MaterialInfoCalls = useMemo(
        () => ({
            editKeyword: async (m, keyword, remove) => {
                const next = {
                    ...m,
                    tags: remove ? (m.tags ?? []).filter((k) => k !== keyword) : [...(m.tags ?? []), keyword],
                };
                setMaterials((list) => list.map((x) => (x.id === m.id ? next : x)));
                return next;
            },
            readText: async () => SampleText,
        }),
        []
    );
    return { materials, calls };
}

// Opens the first column's keyword field and types a letter, as a person would, so the proposals show for a screenshot.
function useOpenedField(root: React.RefObject<HTMLElement>) {
    useEffect(() => {
        if (!Editing) {
            return;
        }
        const add = root.current?.querySelector<HTMLButtonElement>('[data-testid="material-keyword-add"]');
        add?.click();
        const timer = setTimeout(() => {
            const input = root.current?.querySelector<HTMLInputElement>('[data-testid="material-keyword-input"]');
            if (!input) {
                return;
            }
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
            set?.call(input, "s");
            input.dispatchEvent(new Event("input", { bubbles: true }));
        }, 50);
        return () => clearTimeout(timer);
    }, [root]);
}

function Column({
    note,
    material,
    known,
    calls,
}: {
    note: string;
    material: Material;
    known: ReturnType<typeof projectKeywords>;
    calls: MaterialInfoCalls;
}) {
    const [open, setOpen] = useState(true);
    return (
        <div style={{ width: Width }} data-testid="material-info-sample">
            <div className="mb-2 flex items-center gap-2 text-11 text-muted">
                <MaterialInfoToggle open={open} onToggle={setOpen} />
                <span>{note}</span>
            </div>
            <MaterialInfo material={material} known={known} open={open} currentWorkspaceId="ws-1" calls={calls} />
        </div>
    );
}

export function MaterialInfoPreview() {
    const { materials, calls } = useRegistry();
    const known = useMemo(() => projectKeywords(materials, "demo"), [materials]);
    const root = useRef<HTMLDivElement>(null);
    useOpenedField(root);
    const notes = [
        "A · Markdown file",
        "B · PDF, no title, no about line",
        "C · refused for a possible secret",
        "D · link, no text",
    ];
    return (
        <div ref={root} className="flex flex-wrap items-start gap-10 p-6" data-testid="material-info-preview">
            {materials.map((m, i) => (
                <Column key={m.id} note={notes[i]} material={m} known={known} calls={calls} />
            ))}
        </div>
    );
}
