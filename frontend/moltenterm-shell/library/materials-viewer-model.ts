// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Materials viewer's rules (FR-MAT-019, #3004): what a material is shown as in place, by its kind and its file;
// the zoom of an image and the page of a PDF; how a data file is coloured; which key does what; and the facts the side
// column states. Pure: the components draw them and the tests pin them.

import {
    Material,
    materialCopied,
    materialFolderPath,
    MaterialKindDocument,
    MaterialKindImage,
    MaterialKindLink,
    MaterialKindOther,
    MaterialKindPage,
    MaterialKindPdf,
    MaterialKindText,
    MaterialKindVideo,
    materialOpenPlan,
} from "./materials-model";

// ---------- Layout ----------

// From this width the list and the viewer sit side by side; below it the viewer covers the list as one pane (AC5).
export const MaterialsViewerMinWidth = 760;

// From this width of the viewer the side column sits beside the stage; below it the column takes the stage's place.
export const MaterialsViewerInfoMinWidth = 640;

// ---------- What a material is shown as ----------

export type ViewerKind = "page" | "image" | "pdf" | "markdown" | "data" | "link" | "file";
export type DataFormat = "json" | "csv" | "plain";

// Why a file card is drawn instead of the file: it may hold a secret, its file is gone, or no viewer reads its type.
export type FileReason = "held" | "gone" | "type";

export type ViewerPlan = {
    kind: ViewerKind;
    // The local file the stage reads, "" for a link or a card.
    path: string;
    format?: DataFormat;
    reason?: FileReason;
};

const HtmlExtensions = new Set(["html", "htm"]);
const MarkdownExtensions = new Set(["md", "markdown", "mdown", "mkd", "mdx"]);

const JsonExtensions = new Set(["json", "jsonl", "ndjson", "json5", "jsonc", "geojson", "webmanifest"]);
const CsvExtensions = new Set(["csv", "tsv"]);
const TextExtensions = new Set([
    ...["txt", "text", "log", "yaml", "yml", "toml", "xml", "ini", "cfg", "conf", "properties", "sql", "diff", "patch"],
    ...["sh", "bash", "zsh", "fish", "ps1", "bat", "js", "mjs", "cjs", "jsx", "ts", "tsx", "css", "scss", "less"],
    ...["py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs", "php", "lua", "pl", "r", "dart"],
    ...["vue", "svelte", "graphql", "proto", "tf", "lock", "rst", "adoc", "tex", "org"],
]);

// A file that is probably a credential: the viewer never reads it, whatever its kind says. The registry's own secret
// detection holds a copy back (`copy: "secret"`), and the original it points to is held back here too.
//
// The rule is the one the capture of a material keeps (`forbidden` in pkg/molten/materials/guard.go: the extensions, the
// names, the `id_` and `.env` prefixes), which this file mirrors because the viewer reads in the browser;
// materials-viewer-secrets.test.ts reads the Go file and fails when the capture's rule grows past the viewer's.
// The viewer holds back more than the capture refuses to keep, since a card costs one click and a shown secret cannot be
// taken back: the other key and keystore formats, the files the handoff brief never quotes (pkg/molten/agenthandoff),
// and the names that say it (`prod.env`, `secrets.yaml`).
const SensitiveExtensions = new Set([
    ...["pem", "key", "p12", "pfx", "p8", "ppk", "jks", "keystore", "pkcs12", "keychain", "kdbx", "asc", "gpg"],
    ...["env", "tfvars", "tfstate", "kubeconfig"],
]);
const SensitiveNames = new Set([
    ...[".npmrc", ".netrc", ".pgpass", ".pypirc", ".git-credentials", ".htpasswd", "credentials", "kubeconfig"],
    ...["known_hosts", "authorized_keys"],
]);
const SensitivePrefixes = [".env", "id_"];
// A file whose name, before its extension, ends with the word: `secrets.yaml`, `prod-secrets.json`, `.secrets`; not a note
// that is about secrets (`secrets-policy.md`).
const SecretStem = /(^|[._-])secrets?$/;

export function pathBase(path: string): string {
    const clean = (path ?? "").replace(/[\\/]+$/, "");
    return clean.split(/[\\/]/).pop() ?? "";
}

// The extension in lower case, without its dot; a name that only starts with a dot (".env") has none.
export function fileExtension(path: string): string {
    const base = pathBase(path);
    const i = base.lastIndexOf(".");
    return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

export function isSensitiveFile(path: string): boolean {
    const base = pathBase(path).toLowerCase();
    if (!base) {
        return false;
    }
    if (SensitivePrefixes.some((prefix) => base.startsWith(prefix)) || SensitiveNames.has(base)) {
        return true;
    }
    const ext = fileExtension(base);
    if (SensitiveExtensions.has(ext)) {
        return true;
    }
    return SecretStem.test(ext ? base.slice(0, -(ext.length + 1)) : base);
}

// The file the viewer reads: the kept copy, else the original while it exists.
export function viewerFile(m: Material): string {
    return materialFolderPath(m) ?? "";
}

export function dataFormat(path: string): DataFormat {
    const ext = fileExtension(path);
    if (JsonExtensions.has(ext)) {
        return "json";
    }
    return CsvExtensions.has(ext) ? "csv" : "plain";
}

function cardPlan(path: string, reason: FileReason): ViewerPlan {
    return { kind: "file", path, reason };
}

// The stage of a material (AC1 to AC6): a page in the sandboxed frame, an image fitted, a PDF page by page, a Markdown
// file rendered, a data or text file read where it is, a link or a reference whose file is gone as the card of its
// address. A kind with no viewer (a video, a document, an archive) is a card with its actions.
export function viewerPlan(m: Material): ViewerPlan {
    if (m == null) {
        return cardPlan("", "gone");
    }
    if (m.kind === MaterialKindLink) {
        return m.link ? { kind: "link", path: "" } : cardPlan("", "gone");
    }
    const path = viewerFile(m);
    const fallback = (): ViewerPlan => (m.link ? { kind: "link", path: "" } : cardPlan("", "gone"));
    if (!path) {
        return fallback();
    }
    if (m.copy === "secret" || isSensitiveFile(path)) {
        return cardPlan(path, "held");
    }
    const ext = fileExtension(path);
    switch (m.kind) {
        case MaterialKindPage:
            return HtmlExtensions.has(ext) ? { kind: "page", path } : cardPlan(path, "type");
        case MaterialKindPdf:
            return { kind: "pdf", path };
        case MaterialKindImage:
            return { kind: "image", path };
        case MaterialKindText:
            if (MarkdownExtensions.has(ext)) {
                return { kind: "markdown", path };
            }
            return { kind: "data", path, format: dataFormat(path) };
        case MaterialKindOther:
            if (MarkdownExtensions.has(ext)) {
                return { kind: "markdown", path };
            }
            if (JsonExtensions.has(ext) || CsvExtensions.has(ext) || TextExtensions.has(ext)) {
                return { kind: "data", path, format: dataFormat(path) };
            }
            return cardPlan(path, "type");
        case MaterialKindVideo:
        case MaterialKindDocument:
            return cardPlan(path, "type");
    }
    return cardPlan(path, "type");
}

// Whether the viewer shows the page of a material in the sandboxed frame, which says "No network" on the bar.
export function viewerIsPage(plan: ViewerPlan): boolean {
    return plan?.kind === "page";
}

// ---------- The one action that leaves the viewer ----------

// "Open in a panel" is calm and never needed (AC6): the viewer shows the material itself. The one orange button of the
// viewer is "Show it in a panel", on a link the viewer cannot show without the network.
export type ViewerOpenAction = {
    key: "showIt" | "openInPanel" | "showInPanel" | "openFile";
    primary: boolean;
};

export function viewerOpenAction(m: Material, plan: ViewerPlan, panelOpen: boolean): ViewerOpenAction {
    const how = materialOpenPlan(m)?.how;
    if (!panelOpen && (how == null || how === "folder")) {
        return null;
    }
    const noNetwork = plan?.kind === "link";
    if (panelOpen) {
        return { key: "showIt", primary: noNetwork };
    }
    if (how === "native") {
        return { key: "openFile", primary: false };
    }
    return noNetwork ? { key: "showInPanel", primary: true } : { key: "openInPanel", primary: false };
}

// ---------- Image zoom ----------

export const ZoomSteps = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
export const ZoomMin = ZoomSteps[0];
export const ZoomMax = ZoomSteps[ZoomSteps.length - 1];

// The step after (dir 1) or before (dir -1) a scale: the first one that differs from it by more than a hair.
export function nextZoom(scale: number, dir: 1 | -1): number {
    const at = scale > 0 ? scale : 1;
    if (dir > 0) {
        return ZoomSteps.find((s) => s > at * 1.001) ?? ZoomMax;
    }
    return [...ZoomSteps].reverse().find((s) => s < at / 1.001) ?? ZoomMin;
}

export function clampZoom(scale: number): number {
    if (!(scale > 0)) {
        return 1;
    }
    return Math.min(ZoomMax, Math.max(ZoomMin, scale));
}

// The scale that shows a picture whole in its box, never above its own size.
export function fitScale(box: { width: number; height: number }, natural: { width: number; height: number }): number {
    if (!(natural?.width > 0) || !(natural?.height > 0) || !(box?.width > 0) || !(box?.height > 0)) {
        return 1;
    }
    return Math.min(1, box.width / natural.width, box.height / natural.height);
}

export function zoomText(scale: number, locale: string): string {
    return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(scale);
}

// A pinch on a trackpad reaches the page as a run of small wheel events with the control key down (spreading the fingers
// is a negative delta). One step of the scale takes this much of them, so a pinch goes a step at a time instead of
// racing through the scale.
export const PinchStepDelta = 24;

export function pinchStep(carry: number, deltaY: number): { dir: 1 | -1 | 0; carry: number } {
    const total = (Number.isFinite(carry) ? carry : 0) + (Number.isFinite(deltaY) ? deltaY : 0);
    if (Math.abs(total) < PinchStepDelta) {
        return { dir: 0, carry: total };
    }
    return { dir: total < 0 ? 1 : -1, carry: 0 };
}

// ---------- PDF page by page ----------

export function clampPage(page: number, pages?: number): number {
    const n = Number.isFinite(page) ? Math.trunc(page) : 1;
    const top = pages != null && pages > 0 ? pages : Number.MAX_SAFE_INTEGER;
    return Math.min(top, Math.max(1, n));
}

// The native viewer shows one page, fitted, with none of its own chrome: the toolbar, the side panels and the scrollbars
// are the viewer's own bar. The fragment is read by the viewer in the frame; the capability address stays the same.
export function pdfPageUrl(resource: string, page: number): string {
    return `${resource}#page=${clampPage(page)}&view=Fit&toolbar=0&navpanes=0&scrollbar=0`;
}

// ---------- Reading a text file where it is ----------

// The first bytes of a text file are read, never the whole of a large one (AC4).
export const ViewerTextCap = 256 * 1024;
export const ViewerMaxLines = 1500;
export const ViewerMaxLineChars = 1200;

export type TextRead = { text: string; truncated: boolean };

// The read asks for one byte more than the cap: the page cannot read a ranged answer's Content-Range (the backend is
// another origin), so the extra byte is how it knows the file went on.
export function textRangeHeader(cap: number): string {
    return `bytes=0-${cap}`;
}

// What the ranged read returned: the text of its first `cap` bytes, and whether the file went on past them. A server
// that ignores the range sends the whole file, which is cut here.
export function textRead(body: Uint8Array, cap: number): TextRead {
    const truncated = body.length > cap;
    const bytes = truncated ? body.subarray(0, cap) : body;
    let text = new TextDecoder("utf-8").decode(bytes);
    // A character cut in two at the end of the read is no character of the file.
    if (truncated && text.endsWith("�")) {
        text = text.slice(0, -1);
    }
    return { text, truncated };
}

export function wordCount(text: string): number {
    const words = (text ?? "").trim().match(/\S+/g);
    return words ? words.length : 0;
}

// A leading front matter block of a Markdown file (`---` … `---`) is the file's own metadata, not its text.
export function stripFrontMatter(text: string): string {
    const src = text ?? "";
    const m = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(src);
    return m ? src.slice(m[0].length) : src;
}

// ---------- A data file, coloured ----------

// k: a key or a header, s: a string, n: a number or a keyword, p: punctuation, x: any other text.
export type DataTokenKind = "k" | "s" | "n" | "p" | "x";
export type DataToken = { kind: DataTokenKind; text: string };
export type DataLine = { n: number; tokens: DataToken[]; cut: boolean };

const JsonToken =
    /("(?:[^"\\]|\\.)*"?)(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])|(\s+)|([^\s"{}[\],:]+)/g;

function jsonTokens(line: string): DataToken[] {
    const tokens: DataToken[] = [];
    for (const m of line.matchAll(JsonToken)) {
        if (m[1] !== undefined) {
            tokens.push({ kind: m[2] !== undefined ? "k" : "s", text: m[1] });
            if (m[2] !== undefined) {
                tokens.push({ kind: "p", text: m[2] });
            }
        } else if (m[3] !== undefined || m[4] !== undefined) {
            tokens.push({ kind: "n", text: m[3] ?? m[4] });
        } else if (m[5] !== undefined) {
            tokens.push({ kind: "p", text: m[5] });
        } else {
            tokens.push({ kind: "x", text: m[6] ?? m[7] });
        }
    }
    return tokens;
}

function csvTokens(line: string, header: boolean): DataToken[] {
    const delimiter = line.includes("\t") && !line.includes(",") ? "\t" : ",";
    const tokens: DataToken[] = [];
    let cell = "";
    let quoted = false;
    const flush = () => {
        if (cell !== "") {
            tokens.push({ kind: header ? "k" : "x", text: cell });
        }
        cell = "";
    };
    for (const ch of line) {
        if (ch === '"') {
            quoted = !quoted;
            cell += ch;
        } else if (ch === delimiter && !quoted) {
            flush();
            tokens.push({ kind: "p", text: ch });
        } else {
            cell += ch;
        }
    }
    flush();
    return tokens;
}

function cutLine(line: string): { text: string; cut: boolean } {
    return line.length > ViewerMaxLineChars
        ? { text: line.slice(0, ViewerMaxLineChars), cut: true }
        : { text: line, cut: false };
}

export type DataDoc = { lines: DataLine[]; moreLines: boolean };

// The lines of a data file with their tokens, up to ViewerMaxLines of ViewerMaxLineChars each. The colours are the file's
// own structure (a JSON key, a string, a number; a header row), never a guess about what a line means.
export function dataDoc(text: string, format: DataFormat): DataDoc {
    const all = (text ?? "").replace(/\r\n?/g, "\n").split("\n");
    if (all.length > 1 && all[all.length - 1] === "") {
        all.pop();
    }
    const shown = all.slice(0, ViewerMaxLines);
    const lines = shown.map((raw, i) => {
        const { text: line, cut } = cutLine(raw);
        const tokens =
            format === "json"
                ? jsonTokens(line)
                : format === "csv"
                  ? csvTokens(line, i === 0)
                  : [{ kind: "x" as const, text: line }];
        return { n: i + 1, tokens: line === "" ? [] : tokens, cut };
    });
    return { lines, moreLines: all.length > shown.length };
}

// ---------- Keys ----------

export type ViewerKeyContext = {
    // The quick look is open over the library.
    quickLook: boolean;
    // The viewer is open: Escape closes it (side by side, the column says so; as the only pane of a narrow section,
    // back to the list).
    paneOpen: boolean;
    // The target takes keys itself: a text field, a menu, a question.
    typing: boolean;
    // The target is a button or a link: Space and Enter belong to it.
    activating: boolean;
    // The stage shows an image, whose zoom the plus and minus keys drive.
    zoomable: boolean;
};

export type ViewerKeyAction =
    | "none"
    | "previous"
    | "next"
    | "quicklook-open"
    | "quicklook-close"
    | "quicklook-previous"
    | "quicklook-next"
    | "pane-close"
    | "zoom-in"
    | "zoom-out"
    | "zoom-fit";

export type ViewerKeyEvent = {
    key: string;
    code?: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
};

// ↑ and ↓ go through the list and the viewer follows; Space opens the quick look, with ← and → inside it; Escape closes
// the quick look, then the viewer, and only once the viewer is closed leaves the key to the library (AC9).
export function viewerKeyAction(e: ViewerKeyEvent, c: ViewerKeyContext): ViewerKeyAction {
    if (e.key === "Escape") {
        if (c.quickLook) {
            return "quicklook-close";
        }
        return c.paneOpen ? "pane-close" : "none";
    }
    if (c.quickLook) {
        if (e.key === " " || e.key === "Spacebar") {
            return "quicklook-close";
        }
        if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
            return "quicklook-previous";
        }
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
            return "quicklook-next";
        }
        return "none";
    }
    if (c.typing) {
        return "none";
    }
    const modified = e.metaKey || e.ctrlKey;
    if (c.zoomable && modified && !e.altKey) {
        if (e.key === "+" || e.key === "=") {
            return "zoom-in";
        }
        if (e.key === "-" || e.key === "_") {
            return "zoom-out";
        }
        if (e.key === "0") {
            return "zoom-fit";
        }
    }
    if (modified || e.altKey || e.shiftKey) {
        return "none";
    }
    if (e.key === "ArrowUp") {
        return "previous";
    }
    if (e.key === "ArrowDown") {
        return "next";
    }
    if ((e.key === " " || e.key === "Spacebar") && !c.activating) {
        return "quicklook-open";
    }
    return "none";
}

// The id next to the current one, never past either end; the current one when it is not in the list.
export function neighborId(order: string[], current: string, dir: 1 | -1): string {
    const i = (order ?? []).indexOf(current);
    if (i < 0) {
        return current;
    }
    return order[Math.min(order.length - 1, Math.max(0, i + dir))];
}

// ---------- The side column ----------

// What the side column says before the metadata index (#3005) has its own rows: "2969-work-folder" is the folder of ticket 2969, titled "work folder"; a folder with no number or another number
// says nothing about its ticket, and neither does a date ("2026-12-15"): a title has letters.
export function ticketTitleFromFolder(folder: string, ticket: number): string {
    const m = /^(\d+)[-_ ]+(.+)$/.exec(pathBase(folder));
    if (!m || (ticket && Number(m[1]) !== ticket)) {
        return "";
    }
    const title = m[2].replace(/[-_]+/g, " ").trim();
    return /\p{L}/u.test(title) ? title : "";
}

export function materialShownName(m: Material): string {
    return pathBase(viewerFile(m)) || m?.originalname || "";
}

// A material with no kept copy is read where it is, in the work folder or wherever the agent left it: the foot says so.
export function readInPlace(m: Material): boolean {
    return m != null && !materialCopied(m) && !!m.original && !m.originalgone;
}
