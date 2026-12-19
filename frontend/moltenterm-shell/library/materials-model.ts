// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The library's Materials section (FR-MAT-002, DS-MAT-005): what agents produced outside the repository, kept per
// project by wavesrv's registry (FR-MAT-001, pkg/molten/materials). The route's names and types, and the rules the
// section shows its rows by.

import { when } from "../time-format";
import { matchesQuery } from "./library-model";

// must match pkg/molten/agentmaterials.go
export const MaterialsRoute = "molten:materials";
export const MaterialsEvent = "molten:materials";
export const MaterialsAllScope = "all";
export const MaterialsListCommand = "moltenmaterialslist";
export const MaterialRenameCommand = "moltenmaterialrename";
export const MaterialPinCommand = "moltenmaterialpin";
export const MaterialDeleteCopyCommand = "moltenmaterialdeletecopy";
export const MaterialRestoreCommand = "moltenmaterialrestore";
export const MaterialCopyCommand = "moltenmaterialcopy";
export const MaterialsRecoverCommand = "moltenmaterialsrecover";
export const MaterialOpenedCommand = "moltenmaterialopened";
export const MaterialPanelCaptureCommand = "moltenmaterialpanelcapture";
export const MaterialsNoProject = "noproject";

export const MaterialKindPage = "page";
export const MaterialKindLink = "link";
export const MaterialKindPdf = "pdf";
export const MaterialKindImage = "image";
export const MaterialKindVideo = "video";
export const MaterialKindText = "text";
export const MaterialKindDocument = "document";
// A file of the work folder of a type Materials never keeps (json, yaml, toml, code, an archive): listed, never copied.
export const MaterialKindOther = "other";

export const MaterialShownCommand = "moltenmaterialshown";

export const MaterialSourcePublished = "published";
export const MaterialSourceNamed = "named";
export const MaterialSourceDeclared = "declared";
export const MaterialSourceBrought = "brought";
// A local page an agent opened in MoltenTerm's browser, and a file written in the project's work folder (#2969).
export const MaterialSourceOpened = "opened";
export const MaterialSourceWork = "work";

export const MaterialCopyKept = "kept";
export const MaterialCopyTooLarge = "toolarge";
export const MaterialCopyType = "type";
// A file the secret detection refused: it is not indexed (FR-MAT-020 AC8) and has no keyword, about line or text.
export const MaterialCopySecret = "secret";

// Undo of a deleted copy (AC11).
export const MaterialUndoMs = 10000;

export type MaterialVersion = { n: number; at: number; title?: string; size: number; files?: number };

// The view a material was last open in, as the registry remembers it (#1546).
export type MaterialPlace = { workspaceid: string; workspace?: string; tabid: string; view?: string; at?: number };

export type Material = {
    id: string;
    project: string;
    title: string;
    autotitle?: string;
    renamed?: boolean;
    originalname?: string;
    kind: string;
    source: string;
    link?: string;
    original?: string;
    originalgone?: boolean;
    maybelost?: boolean;
    copy?: string;
    copypath?: string;
    size?: number;
    files?: number;
    versions?: MaterialVersion[];
    pinned?: boolean;
    thumb?: boolean;
    thumbpath?: string;
    thumbpanel?: boolean;
    thumbat?: number;
    lastopened?: MaterialPlace;
    agent?: string;
    tool?: string;
    sessionid?: string;
    subject?: string;
    // The ticket the material belongs to, for the grouping by ticket: that of its work folder, else its session's.
    ticket?: number;
    // The folder of the project's work folder that holds the original ("2969-work-folder", "misc/2026-12-15").
    workfolder?: string;
    // The file as the agent showed it, when the original is its copy in the work folder.
    shown?: string;
    workspaceid?: string;
    blockid?: string;
    created: number;
    updated: number;
    // The metadata index (FR-MAT-020, materials-metadata.ts): what an agent said, the keywords, the ticket's title, and
    // what was read out of the copy. The text itself is read on demand.
    about?: string;
    tags?: string[];
    tagsremoved?: string[];
    tickettitle?: string;
    index?: MaterialIndex;
};

// What was read out of a material's copy, on this computer (pkg/molten/agentmaterials.go, MaterialIndex).
export type MaterialIndex = {
    version: number;
    hash?: string;
    words?: number;
    headings?: number;
    pages?: number;
    lead?: string;
    // The first distinct words of the text, space apart: what the search reads of it (pkg/molten/agentmaterials.go).
    terms?: string;
    // The read of this version began and has not ended (a crash in the reader leaves it so): it has no text.
    reading?: boolean;
};

export type MaterialsProject = { key: string; folder?: string; name?: string; count?: number };

export type MaterialsView = {
    project: MaterialsProject;
    materials: Material[];
    workfiles: number;
    // With every project asked for: the drawers that hold materials (their materials come with `materials`).
    projects?: MaterialsProject[];
};

export type MaterialsChanged = { project: string; ids?: string[] };

// When it arrived: its latest version, else its creation. Not `updated`, which a rename or a pin moves too: renaming
// a material must not bring it to the top of Today.
export function materialAt(m: Material): number {
    const latest = (m?.versions ?? []).reduce((at, v) => Math.max(at, v?.at ?? 0), 0);
    return latest || m?.created || 0;
}

// The current version's number; the first is 1.
export function materialVersion(m: Material): number {
    return (m?.versions ?? []).reduce((n, v) => Math.max(n, v?.n ?? 0), 0);
}

export function materialCopied(m: Material): boolean {
    return m?.copy === MaterialCopyKept && (m.versions?.length ?? 0) > 0;
}

export function linkHost(link: string): string {
    if (!link) {
        return "";
    }
    try {
        return new URL(link).host;
    } catch {
        return "";
    }
}

export type MaterialGroup = {
    key: string;
    // library.materials.day.<labelKey>, or a date when labelKey is null.
    labelKey: string;
    label?: string;
    // Within a day the rows say only the time.
    timeOnly: boolean;
    items: Material[];
};

function dayStart(at: number): number {
    const d = new Date(at);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
}

function dayLabel(at: number, now: number, locale: string): string {
    const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
    return when(at, sameYear ? "weekdayLongDay" : "weekdayLongDayYear", { locale });
}

// Pinned first, then by day (Today, Yesterday, then dates), the newest first in each (AC2, AC5).
export function groupMaterials(materials: Material[], now: number, locale: string): MaterialGroup[] {
    const sorted = [...(materials ?? [])]
        .filter((m) => m != null)
        .sort((a, b) => materialAt(b) - materialAt(a) || a.id.localeCompare(b.id));
    const groups: MaterialGroup[] = [];
    const pinned = sorted.filter((m) => m.pinned);
    if (pinned.length > 0) {
        groups.push({ key: "pinned", labelKey: "pinned", timeOnly: false, items: pinned });
    }
    const today = dayStart(now);
    const yesterday = dayStart(today - 1);
    for (const m of sorted) {
        if (m.pinned) {
            continue;
        }
        const day = dayStart(materialAt(m));
        const key = `day:${day}`;
        let group = groups.find((g) => g.key === key);
        if (group == null) {
            const labelKey = day === today ? "today" : day === yesterday ? "yesterday" : null;
            group = {
                key,
                labelKey,
                label: labelKey == null ? dayLabel(day, now, locale) : undefined,
                timeOnly: true,
                items: [],
            };
            groups.push(group);
        }
        group.items.push(m);
    }
    return groups;
}

// Every word in the title, the original name, the agent, the session's subject, the ticket (#1318) or the host (AC6), and
// what the metadata index adds (FR-MAT-020): the ticket's title, the about line, the keywords, and the words of the text
// (the first distinct ones: the text itself is read on demand), none of which a file refused for a possible secret has.
export function materialSearchTexts(m: Material): string[] {
    return [
        m.title,
        materialDisplayTitle(m),
        m.autotitle,
        m.originalname,
        m.agent,
        m.subject,
        m.ticket ? `#${m.ticket}` : "",
        m.workfolder,
        linkHost(m.link),
        ...(m.copy === MaterialCopySecret
            ? []
            : [m.tickettitle, m.about, ...(m.tags ?? []), m.index?.lead, m.index?.terms]),
    ];
}

export function filterMaterials(materials: Material[], query: string): Material[] {
    return (materials ?? []).filter((m) => matchesQuery(materialSearchTexts(m), query));
}

// A material's form, as the row's pill says it (AC3): its key under library.materials.form, and whether it is a state
// to notice ("Not copied"), never the action colour.
export type MaterialForm = { key: string; warn: boolean };

export function materialForm(m: Material): MaterialForm {
    if (m?.copy === MaterialCopyType) {
        return { key: "notCopiedType", warn: true };
    }
    const copied = materialCopied(m);
    if (copied && m.link) {
        return { key: "linkCopy", warn: false };
    }
    if (copied) {
        return { key: "copy", warn: false };
    }
    if (m.link && m.kind === MaterialKindLink) {
        return { key: "link", warn: false };
    }
    if (m.link) {
        return { key: "linkNotCopied", warn: true };
    }
    return { key: "notCopied", warn: true };
}

// Where it comes from when it is not a publication: its key under library.materials.origin (AC3).
export function materialOriginKey(m: Material): string {
    switch (m?.source) {
        case MaterialSourceNamed:
            return m.agent ? "namedBy" : "named";
        case MaterialSourceDeclared:
            return m.agent ? "declaredBy" : "declared";
        case MaterialSourceBrought:
            return "brought";
        case MaterialSourceOpened:
            return m.agent ? "openedBy" : "opened";
        case MaterialSourceWork:
            return m.agent ? "workBy" : "work";
    }
    return null;
}

export function materialLinkedFiles(m: Material): number {
    const current = (m?.versions ?? []).find((v) => v?.n === materialVersion(m));
    return current?.files ?? m?.files ?? 0;
}

// The file Show in folder reveals: the kept copy, or the original while it exists (AC10).
export function materialFolderPath(m: Material): string {
    if (materialCopied(m) && m.copypath) {
        return m.copypath;
    }
    if (m?.original && !m.originalgone) {
        return m.original;
    }
    return null;
}

// The file a panel shows: the kept copy, else the original while it exists.
function materialFile(m: Material): string {
    return materialFolderPath(m);
}

export type MaterialOpen =
    | { how: "browser"; url: string }
    | { how: "preview"; path: string }
    | { how: "native"; path: string }
    | { how: "folder"; path: string };

// How Open in a view opens it, by kind (AC7): a link in a browser panel, a PDF, image, video or text in the Preview
// panel, a page by its online version (the local-page address comes with FR-MAT-004, until then Show in folder), a
// document in the application of this computer. Null when there is nothing left to open.
export function materialOpenPlan(m: Material): MaterialOpen {
    if (m == null) {
        return null;
    }
    const file = materialFile(m);
    switch (m.kind) {
        case MaterialKindLink:
            return m.link ? { how: "browser", url: m.link } : null;
        case MaterialKindPage:
            if (m.link) {
                return { how: "browser", url: m.link };
            }
            return file ? { how: "folder", path: file } : null;
        case MaterialKindPdf:
        case MaterialKindImage:
        case MaterialKindVideo:
        case MaterialKindText:
            if (file) {
                return { how: "preview", path: file };
            }
            return m.link ? { how: "browser", url: m.link } : null;
        case MaterialKindDocument:
            return file ? { how: "native", path: file } : null;
        case MaterialKindOther:
            return file ? { how: "folder", path: file } : null;
    }
    if (m.link) {
        return { how: "browser", url: m.link };
    }
    return file ? { how: "native", path: file } : null;
}

// A panel open now, as the section reads it to say "Show it" (AC8).
export type OpenPanel = { blockId: string; tabId: string; view: string; file?: string; urls?: string[] };

function panelUrlKey(url: string): string {
    return (url ?? "").replace(/#.*$/, "").replace(/\/+$/, "");
}

function panelPathKey(path: string): string {
    return (path ?? "").replace(/\/+$/, "");
}

export function makeOpenPanelLookup(panels: OpenPanel[]): (m: Material) => OpenPanel {
    type Match = { panel: OpenPanel; order: number };
    const urls = new Map<string, Match>();
    const files = new Map<string, Match>();
    for (const [order, panel] of (panels ?? []).entries()) {
        const match = { panel, order };
        for (const url of panel.urls ?? []) {
            if (url && !urls.has(panelUrlKey(url))) urls.set(panelUrlKey(url), match);
        }
        if (panel.file && !files.has(panelPathKey(panel.file))) files.set(panelPathKey(panel.file), match);
    }
    return (m) => {
        if (m == null) return null;
        let first = m.link ? urls.get(panelUrlKey(m.link)) : undefined;
        for (const file of [m.copypath, m.original]) {
            const match = file ? files.get(panelPathKey(file)) : undefined;
            if (match && (!first || match.order < first.order)) first = match;
        }
        return first?.panel ?? null;
    };
}

// The panel already showing the material, if any: its link in a browser panel, or its copy or original in a preview.
export function findOpenPanel(panels: OpenPanel[], m: Material): OpenPanel {
    return makeOpenPanelLookup(panels)(m);
}

// The grey count on the section's entry (AC12): what arrived since the last visit; a first visit counts everything.
export function newMaterialsCount(materials: Material[], lastSeen: number): number {
    return (materials ?? []).filter((m) => (m?.created ?? 0) > (lastSeen ?? 0)).length;
}

// The name the sidebar gives the workspace's project (#1508): the workspace's own project name, else the drawer's
// repository folder name. Never the drawer's key: a drawer that never held a material has no folder on record yet.
export function materialsProjectName(workspaceProjectName: string, project: MaterialsProject): string {
    if (workspaceProjectName) {
        return workspaceProjectName;
    }
    if (project?.name) {
        return project.name;
    }
    const folder = (project?.folder ?? "").replace(/[\\/]+$/, "");
    return folder.split(/[\\/]/).pop() ?? "";
}

// A size as the rows say it, in the interface's language ("11 MB", "11 Mo").
export function materialSizeText(bytes: number, locale: string): string {
    if (!bytes || bytes <= 0) {
        return "";
    }
    const [value, unit] =
        bytes >= 1000 * 1000 * 1000
            ? [bytes / 1e9, "gigabyte"]
            : bytes >= 1000 * 1000
              ? [bytes / 1e6, "megabyte"]
              : bytes >= 1000
                ? [bytes / 1e3, "kilobyte"]
                : [bytes, "byte"];
    return new Intl.NumberFormat(locale, {
        style: "unit",
        unit,
        unitDisplay: "short",
        maximumFractionDigits: value < 10 ? 1 : 0,
    }).format(value);
}

// A copy the developer can still ask for (AC10): "Keep a copy" on a reference whose original exists, up to the
// requested limit, and "Keep anyway" on one the secret detection held back.
export const MaterialRequestedLimit = 500 * 1000 * 1000;

export type MaterialKeepOffer = "keep" | "keepanyway";

export function materialKeepOffer(m: Material): MaterialKeepOffer {
    if (m == null || materialCopied(m) || !m.original || m.originalgone || m.copy === MaterialCopyType) {
        return null;
    }
    if (m.copy === "secret") {
        return "keepanyway";
    }
    if (m.copy === "spacefull" || (m.size ?? 0) > MaterialRequestedLimit) {
        return null;
    }
    return "keep";
}

// Title edits: an empty title brings the automatic one back (the registry's rule).
export function renamedTitle(input: string): string {
    return (input ?? "").trim();
}

// ---------- Search past sessions (FR-MAT-008) ----------

// A search reads gigabytes of transcripts for a large project: its call waits much longer than the others.
export const MaterialsRecoverTimeoutMs = 10 * 60 * 1000;

export type MaterialsRecovered = {
    sessions: number;
    found: number;
    new: number;
    kept: number;
    gone: number;
    notcopied: number;
};

export type RecoveredPart = { key: string; count?: number };

// What the one-line report says: the materials found, then the sources already erased and those not copied when
// there are any; or that nothing was found, or that no session is left.
export function recoveredParts(r: MaterialsRecovered): RecoveredPart[] {
    if (r == null) {
        return [];
    }
    if ((r.sessions ?? 0) === 0) {
        return [{ key: "library.materials.recover.noSessions" }];
    }
    if ((r.found ?? 0) === 0) {
        return [{ key: "library.materials.recover.none" }];
    }
    const parts: RecoveredPart[] = [{ key: "library.materials.recover.found", count: r.found }];
    if ((r.gone ?? 0) > 0) {
        parts.push({ key: "library.materials.recover.gone", count: r.gone });
    }
    if ((r.notcopied ?? 0) > 0) {
        parts.push({ key: "library.materials.recover.notCopied", count: r.notcopied });
    }
    return parts;
}

// ---------- Cards (#1546, DS-MAT-010) ----------

// From this width the section lays its days out as cards, which fill the width in as many columns as fit; below it keeps
// the rows. A window about 1000 px wide leaves the section near 820 px.
export const MaterialsCardsMinWidth = 520;

// From this width a selected material opens in a panel at the right of the grid (a window about 1000 px wide leaves
// the grid two columns); in a narrower section its actions stay on the card.
export const MaterialsDetailMinWidth = 760;

function decodeSegment(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

const UuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A path segment that is an identifier, not a word: a UUID, a number, a long hex string, or a token of 16 characters
// or more without separators that mixes digits or cases ("Nsoo26jhabxfARV9iFx3in"). A long plain word stays readable.
export function looksLikeId(segment: string): boolean {
    const s = (segment ?? "").trim();
    if (!s) {
        return false;
    }
    if (UuidRegex.test(s) || /^\d+$/.test(s) || /^[0-9a-f]{16,}$/i.test(s)) {
        return true;
    }
    if (s.length < 16 || !/^[A-Za-z0-9]+$/.test(s)) {
        return false;
    }
    return /\d/.test(s) || /[a-z][A-Z]|[A-Z]{2}[a-z]/.test(s);
}

function readableSegment(segment: string): boolean {
    return !!segment && segment.length <= 60 && /[A-Za-z]/.test(segment) && !looksLikeId(segment);
}

// A raw address made readable without loading it: its host and the last readable segment of its path (an identifier
// is skipped for the segment before it). Label is empty when no segment reads as words.
export function readableLinkParts(link: string): { host: string; label: string } {
    if (!link) {
        return { host: "", label: "" };
    }
    let url: URL;
    try {
        url = new URL(link);
    } catch {
        return { host: "", label: link };
    }
    const host = url.host.replace(/^www\./, "");
    const segments = url.pathname.split("/").filter(Boolean).map(decodeSegment);
    const last = segments.pop();
    if (readableSegment(last)) {
        return { host, label: last };
    }
    const before = last != null ? segments.pop() : null;
    return { host, label: readableSegment(before) ? before : "" };
}

export function readableLink(link: string): string {
    const { host, label } = readableLinkParts(link);
    return host && label ? `${host} · ${label}` : host || label;
}

function looksLikeAddress(text: string): boolean {
    return /^https?:\/\//i.test((text ?? "").trim());
}

// The title a material shows: the registry's, unless it is only the raw address.
export function materialDisplayTitle(m: Material): string {
    if (m == null) {
        return "";
    }
    const title = (m.title ?? "").trim();
    if (title && !looksLikeAddress(title)) {
        return title;
    }
    return readableLink(title || m.link) || m.id;
}

// Whether the shown title is only the host (the address has no readable segment): the interface then puts the kind
// before it ("Link · claude.ai").
export function materialTitleIsHost(m: Material): boolean {
    if (m == null) {
        return false;
    }
    const title = (m.title ?? "").trim();
    if (title && !looksLikeAddress(title)) {
        return false;
    }
    const parts = readableLinkParts(title || m.link);
    return !!parts.host && !parts.label;
}

// Where a material lives, as its card says it: open in a view of this workspace now, else the place the registry
// remembers, else never opened. Names come resolved; an empty one is left out.
export type MaterialPlaceText = { key: string; vars?: Record<string, string>; live?: boolean };

export function placeName(...names: string[]): string {
    return names.filter((n) => !!n).join(" · ");
}

export function materialPlaceText(
    m: Material,
    live: { workspace: string; view: string },
    currentWorkspaceId: string,
    // A workspace's name as the interface shows it (a default name is translated); names are kept raw.
    shown: (name: string) => string = (name) => name
): MaterialPlaceText {
    if (live != null) {
        return {
            key: "library.materials.place.open",
            vars: { place: placeName(shown(live.workspace), live.view) },
            live: true,
        };
    }
    const last = m?.lastopened;
    if (last == null || !(last.view || last.workspace)) {
        return { key: "library.materials.place.never" };
    }
    if (last.workspaceid === currentWorkspaceId && last.view) {
        return { key: "library.materials.place.closed", vars: { view: last.view } };
    }
    return { key: "library.materials.place.lastOpen", vars: { place: placeName(shown(last.workspace), last.view) } };
}

// The one state chip of a card: none for a plain link, whose kind chip already says it.
export function materialStateChip(m: Material): MaterialForm {
    const form = materialForm(m);
    if (form.key === "link" && m.kind === MaterialKindLink) {
        return null;
    }
    return form;
}

// What fills a card's visual: a local image (its preview, else the image itself), a capture, or the kind icon.
export type MaterialVisual = { path?: string; version?: number };

function materialOriginal(m: Material): string {
    return m.original && !m.originalgone ? m.original : "";
}

function materialCapture(m: Material): MaterialVisual {
    // A page's or a link's visual is the capture of the panel that showed it, kept by the registry (#1560).
    if (m.thumb && m.thumbpanel && m.thumbpath) {
        return { path: m.thumbpath, version: m.thumbat };
    }
    return {};
}

// The small preview of a card. An image shows its own pixels, from the smallest file that has them: its preview, else
// its kept copy, else the original while it exists (#1816).
export function materialVisual(m: Material): MaterialVisual {
    if (m == null) {
        return {};
    }
    if (m.kind === MaterialKindImage) {
        if (m.thumbpath) {
            return { path: m.thumbpath };
        }
        if (materialCopied(m) && m.copypath) {
            return { path: m.copypath };
        }
        const original = materialOriginal(m);
        if (original) {
            return { path: original };
        }
    }
    return materialCapture(m);
}

// The larger preview of the panel that opens on a selected material: an image shows the kept copy or the original
// before its small preview, a page or a link the same capture as its card.
export function materialLargeVisual(m: Material): MaterialVisual {
    if (m == null) {
        return {};
    }
    if (m.kind === MaterialKindImage) {
        if (materialCopied(m) && m.copypath) {
            return { path: m.copypath };
        }
        const original = materialOriginal(m);
        if (original) {
            return { path: original };
        }
    }
    return materialVisual(m);
}

// ---------- Which project's materials (#1816, FR-MAT-002 AC15) ----------

// What the section lists: the workspace's project (the default), one other project, every project, or the materials
// that belong to none.
export type MaterialsScope = { kind: "active" } | { kind: "project"; key: string } | { kind: "all" } | { kind: "none" };

export const ActiveScope: MaterialsScope = { kind: "active" };

export function materialsInScope(materials: Material[], scope: MaterialsScope, activeKey: string): Material[] {
    const list = (materials ?? []).filter((m) => m != null);
    switch (scope?.kind) {
        case "all":
            return list;
        case "none":
            return list.filter((m) => m.project === MaterialsNoProject);
        case "project":
            return list.filter((m) => m.project === scope.key);
    }
    return list.filter((m) => m.project === activeKey);
}

// A drawer's name as the chips say it: its project's name, else its repository folder's.
export function projectDisplayName(project: MaterialsProject): string {
    if (project?.key === MaterialsNoProject) {
        return "";
    }
    if (project?.name) {
        return project.name;
    }
    const folder = (project?.folder ?? "").replace(/[\\/]+$/, "");
    return folder.split(/[\\/]/).pop() ?? "";
}

export type ScopeProject = { key: string; name: string; folder?: string; count: number };

// The projects other than the workspace's that hold materials, by name; a name two projects share keeps their folder
// apart in the list.
export function otherProjects(projects: MaterialsProject[], materials: Material[], activeKey: string): ScopeProject[] {
    const counts = new Map<string, number>();
    for (const m of materials ?? []) {
        counts.set(m.project, (counts.get(m.project) ?? 0) + 1);
    }
    const rtn: ScopeProject[] = [];
    for (const p of projects ?? []) {
        const count = p.count ?? counts.get(p.key) ?? 0;
        if (p.key === activeKey || p.key === MaterialsNoProject || count === 0) {
            continue;
        }
        rtn.push({ key: p.key, name: projectDisplayName(p), folder: p.folder, count });
    }
    return rtn.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

// A scope that names a project the list no longer holds falls back to the workspace's.
export function validScope(scope: MaterialsScope, others: ScopeProject[], activeKey: string): MaterialsScope {
    if (scope?.kind === "project" && (scope.key === activeKey || !others.some((p) => p.key === scope.key))) {
        return ActiveScope;
    }
    return scope ?? ActiveScope;
}

// The name on a card's project chip: the workspace's project by the name the section already shows, the others by
// their drawer's; "" for No project (the interface names it).
export function materialProjectName(
    m: Material,
    activeKey: string,
    activeName: string,
    projects: MaterialsProject[]
): string {
    if (m == null || m.project === MaterialsNoProject) {
        return "";
    }
    if (m.project === activeKey && activeName) {
        return activeName;
    }
    return projectDisplayName((projects ?? []).find((p) => p.key === m.project));
}

export type CardRect = { left: number; top: number; width: number; height: number };
export type GridMove = "up" | "down" | "left" | "right";

// The card the arrow keys go to: left and right in reading order, up and down to the nearest card of the row above or
// below. The day headings break the columns, so it is read from where the cards stand.
export function gridNeighbor(rects: CardRect[], index: number, move: GridMove): number {
    const n = rects?.length ?? 0;
    if (n === 0 || index < 0 || index >= n) {
        return index;
    }
    if (move === "left" || move === "right") {
        return Math.min(n - 1, Math.max(0, index + (move === "right" ? 1 : -1)));
    }
    const cur = rects[index];
    const cx = cur.left + cur.width / 2;
    const cy = cur.top + cur.height / 2;
    let best = index;
    let bestDy = Infinity;
    let bestDx = Infinity;
    rects.forEach((r, i) => {
        const dy = move === "down" ? r.top + r.height / 2 - cy : cy - (r.top + r.height / 2);
        if (i === index || dy <= cur.height / 2) {
            return;
        }
        const dx = Math.abs(r.left + r.width / 2 - cx);
        if (dy < bestDy - 1 || (Math.abs(dy - bestDy) <= 1 && dx < bestDx)) {
            best = i;
            bestDy = dy;
            bestDx = dx;
        }
    });
    return best;
}
