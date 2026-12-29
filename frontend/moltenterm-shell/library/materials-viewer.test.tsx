// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The viewer's bar and its side column (FR-MAT-019, #3004), drawn on invented materials. The stages that load a file or a
// capability need the browser and are proved in the preview server; here the markup that does not.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Material } from "./materials-model";
import { MaterialViewer, MaterialViewerProps, ViewerActions } from "./materials-viewer";
import type { LocalText } from "./materials-viewer-hooks";
import type { ViewerPlan } from "./materials-viewer-model";
import { knownKeywords, MaterialInfo, materialPages } from "./materials-viewer-seam";
import { ViewerFootControls, ViewerStage } from "./materials-viewer-stages";

const Actions: ViewerActions = {
    onBack: () => {},
    onPin: () => {},
    onCopyPath: () => {},
    onCopyLink: () => {},
    onShowInFolder: () => {},
    onOpen: () => {},
    onMenu: () => {},
    onInfoToggle: () => {},
    onRename: () => {},
};

function mat(over: Partial<Material>): Material {
    return {
        id: "m1",
        project: "p",
        title: "Mockup: grouping by ticket",
        kind: "page",
        source: "work",
        created: 1_700_000_000_000,
        updated: 1_700_000_000_000,
        ...over,
    };
}

const page = mat({
    agent: "Arthur",
    ticket: 2969,
    workfolder: "2969-work-folder-in-materials",
    originalname: "mockup.html",
    original: "/work/example/.molten/work/2969-work-folder-in-materials/mockup.html",
    copy: "kept",
    copypath: "/data/materials/example/items/m1/v1/mockup.html",
    size: 38_912,
    versions: [{ n: 1, at: 1_700_000_000_000, size: 38_912 }],
});

function viewer(m: Material, over: Partial<MaterialViewerProps> = {}): string {
    return renderToStaticMarkup(
        <MaterialViewer
            m={m}
            panelOpen={false}
            title={m.title}
            asks={null}
            info={<MaterialInfo material={m} known={[]} />}
            infoOpen={false}
            pane={false}
            zoomRef={{ current: null }}
            actions={Actions}
            {...over}
        />
    );
}

describe("the viewer's bar", () => {
    it("names the kind and the title, and says a page has no network", () => {
        const html = viewer(page);
        expect(html).toContain('data-testid="library-material-viewer"');
        expect(html).toContain('data-kind="page"');
        expect(html).toContain("Mockup: grouping by ticket");
        expect(html).toContain('data-testid="library-viewer-nonet"');
    });

    it("tells a tip with data-tip, never a native title, and names each icon tool", () => {
        const html = viewer(page);
        expect(html).not.toMatch(/\btitle="/);
        for (const id of ["pin", "copy-path", "folder", "info-toggle"]) {
            const tool = html.match(new RegExp(`<button[^>]*data-testid="library-viewer-${id}"[^>]*>`))?.[0] ?? "";
            expect(tool, id).toContain("data-tip=");
            expect(tool, id).toContain("aria-label=");
        }
    });

    it("offers the way back to the list only when it is the only pane", () => {
        expect(viewer(page)).not.toContain('data-testid="library-viewer-back"');
        expect(viewer(page, { pane: true })).toContain('data-testid="library-viewer-back"');
    });

    it("keeps orange for the one link the viewer cannot show without the network", () => {
        const waves = (html: string) => (html.match(/molten-btn-wave/g) ?? []).length;
        const link = mat({ kind: "link", link: "https://example.test/plan", source: "named" });
        expect(waves(viewer(link))).toBe(1);
        expect(viewer(link)).toContain('data-testid="library-viewer-open"');
        expect(waves(viewer(page))).toBe(0);
        const pdf = mat({
            kind: "pdf",
            copy: "kept",
            copypath: "/data/m2/v1/report.pdf",
            versions: [{ n: 1, at: 1, size: 3 }],
        });
        expect(viewer(pdf)).toContain('data-testid="library-viewer-open"');
        expect(waves(viewer(pdf))).toBe(0);
    });

    it("says why a file that cannot be read is not shown, and shows no way to open what is gone", () => {
        const secret = mat({ kind: "text", copy: "secret", original: "/work/.env", originalname: ".env" });
        const html = viewer(secret);
        expect(html).toContain('data-kind="file"');
        expect(html).not.toContain("<pre");
    });

    it("puts what the section adds to the bar after the title", () => {
        const html = viewer(page, { barExtra: <span data-testid="extra">example-project</span> });
        expect(html.indexOf('data-testid="library-viewer-title"')).toBeLessThan(html.indexOf('data-testid="extra"'));
    });
});

describe("a text or data file the viewer could not read", () => {
    const stage = (plan: ViewerPlan, text: LocalText, mdMode: "rendered" | "source" = "rendered") =>
        renderToStaticMarkup(
            <ViewerStage
                plan={plan}
                name="notes"
                address=""
                host=""
                version={1}
                text={text}
                zoom={null}
                page={1}
                mdMode={mdMode}
                actions={null}
            />
        );

    it("says the file could not be read, and draws no text, whatever the kind", () => {
        const failed: LocalText = { status: "failed" };
        const plans: [string, ViewerPlan, "rendered" | "source"][] = [
            ["Markdown, rendered", { kind: "markdown", path: "/w/a.md" }, "rendered"],
            ["Markdown, source", { kind: "markdown", path: "/w/a.md" }, "source"],
            ["JSON", { kind: "data", path: "/w/a.json", format: "json" }, "rendered"],
            ["CSV", { kind: "data", path: "/w/a.csv", format: "csv" }, "rendered"],
            ["plain text", { kind: "data", path: "/w/a.log", format: "plain" }, "rendered"],
        ];
        for (const [name, plan, mode] of plans) {
            const html = stage(plan, failed, mode);
            expect(html, name).toContain("The file could not be read.");
            for (const drawn of ["<pre", "library-viewer-data", "library-viewer-markdown", "library-viewer-source"]) {
                expect(html, `${name}: ${drawn}`).not.toContain(drawn);
            }
        }
    });

    it("draws the text of a file that was read, so the note is not the stage's only answer", () => {
        const ready: LocalText = { status: "ready", read: { text: '{"a": 1}', truncated: false } };
        const html = stage({ kind: "data", path: "/w/a.json", format: "json" }, ready);
        expect(html).toContain('data-testid="library-viewer-data"');
        expect(html).not.toContain("The file could not be read.");
    });
});

describe("the foot of a PDF", () => {
    const foot = (page: number, pages?: number) =>
        renderToStaticMarkup(
            <ViewerFootControls
                plan={{ kind: "pdf", path: "/data/m2/v1/report.pdf" }}
                text={{ status: "idle" } as never}
                zoom={null}
                page={page}
                pages={pages}
                mdMode="rendered"
                onPage={() => {}}
                onMdMode={() => {}}
                where=""
            />
        );

    it("shows no page number it does not know: the count is unknown until the index reads it", () => {
        for (const page of [1, 2, 13]) {
            const html = foot(page, 0);
            expect(html, `page ${page}`).not.toContain('data-testid="library-viewer-page-number"');
            expect(html, `page ${page}`).not.toMatch(/Page \d/);
        }
        expect(foot(13)).not.toMatch(/Page \d/);
        expect(foot(13, 0)).toContain('aria-label="Next page"');
        expect(foot(13, 0)).toContain('aria-label="Previous page"');
    });

    it("says the page and the count once the index gives them, and never a page past the last", () => {
        expect(foot(2, 6)).toContain("Page 2 of 6");
        expect(foot(13, 3)).toContain("Page 3 of 3");
    });

    it("holds the counter in the viewer too: none for a PDF with no count, Page 1 of 6 for one with its count", () => {
        const pdf = mat({
            kind: "pdf",
            copy: "kept",
            copypath: "/data/m2/v1/report.pdf",
            versions: [{ n: 1, at: 1, size: 3 }],
        });
        expect(viewer(pdf)).not.toMatch(/Page \d/);
        expect(viewer({ ...pdf, index: { version: 1, pages: 6 } } as Material)).toContain("Page 1 of 6");
    });
});

describe("the side column", () => {
    const html = renderToStaticMarkup(<MaterialInfo material={page} known={[]} currentWorkspaceId="w1" />);

    it("has the two blocks, in the order a developer looks for a thing", () => {
        const find = html.indexOf('data-testid="library-viewer-find"');
        const from = html.indexOf('data-testid="library-viewer-from"');
        expect(find).toBeGreaterThan(-1);
        expect(from).toBeGreaterThan(find);
        expect(html).toContain("To find it again");
        expect(html).toContain("Where it comes from");
    });

    it("states the ticket with the title its work folder carries, and the name the file had", () => {
        expect(html).toContain("#2969");
        expect(html).toContain("work folder in materials");
        expect(html).toContain("mockup.html");
    });

    it("says only what the registry knows until the metadata index adds more", () => {
        for (const id of ["about", "keywords", "text"]) {
            expect(html).not.toContain(`data-testid="library-viewer-fact-${id}"`);
        }
        for (const id of ["agent", "origin", "date", "file", "place", "state"]) {
            expect(html).toContain(`data-testid="library-viewer-fact-${id}"`);
        }
        expect(html).toContain("Arthur");
        expect(html).toContain("Never opened");
    });

    it("says where it lives now when a view shows it", () => {
        const live = { workspace: "Cadrage", view: "Maquette" };
        const out = renderToStaticMarkup(
            <MaterialInfo material={page} known={[]} currentWorkspaceId="w1" live={live} />
        );
        expect(out).toContain("Cadrage");
        expect(out).toContain("Maquette");
        expect(out).not.toContain("Never opened");
    });

    it("gives the address of a link, with its host", () => {
        const link = mat({
            kind: "link",
            link: "https://claude.example/artifacts/plan",
            agent: "Basile",
            source: "named",
        });
        const out = renderToStaticMarkup(<MaterialInfo material={link} known={[]} />);
        expect(out).toContain("https://claude.example/artifacts/plan");
        expect(out).toContain("claude.example");
    });

    it("says there is nothing more to find a material by when it has no ticket, name or subject", () => {
        const bare = mat({ source: "brought" });
        const out = renderToStaticMarkup(<MaterialInfo material={bare} known={[]} />);
        expect(out).toContain("Nothing but the title to find it by");
    });

    it("draws nothing when it is folded, as the index's column does", () => {
        expect(renderToStaticMarkup(<MaterialInfo material={page} known={[]} open={false} />)).toBe("");
        expect(renderToStaticMarkup(<MaterialInfo material={null} known={[]} />)).toBe("");
    });

    it("names no raw colour: it is the suite's blocks and rows", () => {
        expect(html).toContain("df-tile-room");
        expect(html).not.toMatch(/style="[^"]*(#[0-9a-f]{3,6}|rgb)/i);
    });
});

describe("the seam of the metadata index", () => {
    it("proposes no keyword and knows no page count until the index exists", () => {
        expect(knownKeywords([page], "p")).toEqual([]);
        expect(materialPages(page)).toBe(0);
    });

    it("reads the page count of a PDF where the index puts it", () => {
        expect(materialPages({ ...page, index: { version: 1, pages: 6 } } as Material)).toBe(6);
        expect(materialPages(null)).toBe(0);
    });
});
