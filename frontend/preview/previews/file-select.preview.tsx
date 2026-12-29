// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The file panel with its real components over an invented folder (FR-FILE-006, ticket #2899), to look at the selection
// of several entries without an app instance: click, Cmd/Ctrl-click, Shift-click, the arrows with Shift, Option or Ctrl
// with the arrows, Cmd/Ctrl+Enter, Cmd/Ctrl+A, Escape, the bar and the context menu of a selected row.
// ?w=<px>&h=<px> sizes the panel, ?theme=light, ?lang=fr, ?mac=0 reads the keys as on Windows and Linux.
// Move to trash and Delete permanently (slice 2) run against the invented folder: a trashed entry leaves the listing,
// nothing is touched on any disk. ?conn=dev-box shows the folder as one of a connection (no trash: Delete permanently),
// ?slow=<ms> makes each entry take that long (the line of a long run), ?refuse=a.md,b.md makes those entries refuse
// ("Permission denied") and ?gone=c.md makes them already missing.
// Copy, cut, paste and drag (slices 3 and 4) run against the invented folders through a stand-in for the engine's three calls:
// a copy or a move changes the folders below and nothing else. ?taken=a.md,b.md puts those names in the archive folder (a
// name that clashes), ?project=1 links the workspace to the atlas folder (a bound), ?outside=drafts names the folders the
// engine says are outside the bound, and ?slow, ?refuse and ?gone apply to the transfer as they do to the trash. A bounded
// panel spells its folder and the project with "~", as every path after a first move is spelled: the preview has no
// backend to expand it, and the panel's own check then compares the text.
// Nothing is saved and nothing is read: the folder is the one below.

import { Block } from "@/app/block/block";
import { getApi, getBlockComponentModel } from "@/app/store/global";
import { useWaveEnv } from "@/app/waveenv/waveenv";
import { keydownWrapper, setKeyUtilPlatform } from "@/util/keyutil";
import { setPlatform } from "@/util/platformutil";
import * as React from "react";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { MenuHost } from "../../moltenterm-shell/menu/menu-host";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";
import { makeMockNodeModel } from "../mock/mock-node-model";
import { PreviewWorkspaceId, type MockWaveEnv } from "../mock/mockwaveenv";
import { useRpcOverride, useRpcStreamOverride } from "../mock/use-rpc-override";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
if (query.get("mac") === "0") {
    setPlatform("linux");
    setKeyUtilPlatform("linux");
}

const PreviewBlockId = "5d1c0c6e-3b0a-4a61-9b8e-2f2b6f7a1c01";
const PreviewNodeId = "preview-file-select-node";
const Home = "/home/sam";
const Root = `${Home}/atlas`;
const Docs = `${Root}/docs`;
const Width = `${Number(query.get("w")) || 720}px`;
const Height = `${Number(query.get("h")) || 440}px`;
const Connection = query.get("conn") ?? "";
const SlowMs = Number(query.get("slow")) || 0;
const Refused = new Set((query.get("refuse") ?? "").split(",").filter(Boolean));
const Gone = new Set((query.get("gone") ?? "").split(",").filter(Boolean));
const Taken = (query.get("taken") ?? "").split(",").filter(Boolean);
const Outside = new Set((query.get("outside") ?? "").split(",").filter(Boolean));
const Bounded = query.get("project") === "1";

type Entry = { name: string; kind: string; size: number; day: number; hm: string; dir?: boolean };

const DocsEntries: Entry[] = [
    { name: "archive", kind: "directory", size: 0, day: 18, hm: "09:12", dir: true },
    { name: "assets", kind: "directory", size: 0, day: 21, hm: "11:47", dir: true },
    { name: "drafts", kind: "directory", size: 0, day: 23, hm: "17:30", dir: true },
    { name: "api-notes.md", kind: "text/markdown", size: 4300, day: 22, hm: "16:40" },
    { name: "architecture.md", kind: "text/markdown", size: 12900, day: 20, hm: "10:05" },
    { name: "changelog.md", kind: "text/markdown", size: 31900, day: 24, hm: "09:58" },
    { name: "cover.png", kind: "image/png", size: 290000, day: 12, hm: "14:21" },
    { name: "deploy-guide.md", kind: "text/markdown", size: 8100, day: 19, hm: "08:44" },
    { name: "glossary.md", kind: "text/markdown", size: 2200, day: 3, hm: "15:10" },
    { name: "onboarding.md", kind: "text/markdown", size: 9600, day: 16, hm: "12:33" },
    { name: "release-plan.csv", kind: "text/csv", size: 1300, day: 23, hm: "18:20" },
    { name: "roadmap.md", kind: "text/markdown", size: 5600, day: 22, hm: "09:01" },
    { name: "style-guide.pdf", kind: "application/pdf", size: 1250000, day: 7, hm: "16:55" },
];

const RootEntries: Entry[] = [
    { name: "docs", kind: "directory", size: 0, day: 24, hm: "18:02", dir: true },
    { name: "handbook", kind: "directory", size: 0, day: 15, hm: "10:20", dir: true },
    { name: "src", kind: "directory", size: 0, day: 22, hm: "14:08", dir: true },
    { name: "README.md", kind: "text/markdown", size: 1800, day: 2, hm: "09:30" },
];

const Folders: Record<string, Entry[]> = {
    [Docs]: DocsEntries,
    [Root]: RootEntries,
    [`${Root}/handbook`]: [],
    [`${Root}/src`]: [],
    [`${Docs}/archive`]: Taken.map((name) => ({ name, kind: "text/markdown", size: 900, day: 10, hm: "10:00" })),
    [`${Docs}/assets`]: [],
    [`${Docs}/drafts`]: [],
};

function dirOf(path: string): string {
    return path.slice(0, Math.max(path.lastIndexOf("/"), 1));
}

// The listing names an entry below the home folder "~/..." (wavebase.ReplaceHomeDir), of this computer and of a connection
// alike: the page keeps full paths inside and speaks that form to the panel, as the backend does.
function shown(path: string): string {
    return path === Home || path.startsWith(`${Home}/`) ? `~${path.slice(Home.length)}` : path;
}

function infoOf(parent: string, entry: Entry): FileInfo {
    return {
        path: shown(`${parent}/${entry.name}`),
        dir: shown(parent),
        name: entry.name,
        size: entry.size,
        mode: entry.dir ? 0o040755 : 0o100644,
        modtime: Date.UTC(2026, 11, entry.day, Number(entry.hm.slice(0, 2)), Number(entry.hm.slice(3))),
        isdir: entry.dir === true,
        mimetype: entry.kind,
    };
}

function statOf(path: string): FileInfo {
    if (Folders[path] != null) {
        return {
            path: shown(path),
            dir: shown(dirOf(path)),
            name: path.split("/").pop(),
            mode: 0o040755,
            modtime: Date.UTC(2026, 11, 24, 18, 2),
            isdir: true,
            mimetype: "directory",
            supportsmkdir: true,
        };
    }
    return { path: shown(path), dir: shown(dirOf(path)), name: path.split("/").pop(), notfound: true };
}

function removeFromFolder(path: string) {
    const parent = dirOf(path);
    const name = path.split("/").pop();
    Folders[parent] = (Folders[parent] ?? []).filter((entry) => entry.name !== name);
}

function afterSlowMs(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, SlowMs));
}

function entryAt(path: string): Entry | undefined {
    const name = path.split("/").pop();
    return (Folders[dirOf(path)] ?? []).find((entry) => entry.name === name);
}

// "a.md" becomes "a (2).md" when the folder holds "a.md" already, and "a (3).md" when it holds that one too.
function keepBothName(folder: string, name: string): string {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    const present = new Set((Folders[folder] ?? []).map((entry) => entry.name));
    for (let n = 2; ; n++) {
        const next = `${stem} (${n})${ext}`;
        if (!present.has(next)) {
            return next;
        }
    }
}

const CanceledTokens = new Set<string>();

// The stand-in for one call of the engine: it takes SlowMs in steps, so a Stop that cancels its token ends it at once.
async function slowStep(token: string): Promise<boolean> {
    const step = 50;
    for (let waited = 0; waited < SlowMs; waited += step) {
        if (CanceledTokens.has(token)) {
            return false;
        }
        await new Promise((resolve) => setTimeout(resolve, step));
    }
    return !CanceledTokens.has(token);
}

function expandHome(path: string): string {
    return path === "~" || path.startsWith("~/") ? Home + path.slice(1) : path;
}

function pathOf(data: { path?: string; info?: { path?: string } }): string {
    const raw = (data?.path ?? data?.info?.path ?? Docs).replace(/^wsh:\/\/[^/]*/, "").replace(/^\/~/, "~");
    return expandHome(raw.replace(/^\/+/, "/").replace(/\/+$/, "") || "/");
}

export default function FileSelectPreview() {
    const env = useWaveEnv();
    const nodeModel = React.useMemo(() => {
        const mock = env as unknown as MockWaveEnv;
        const oref = `block:${PreviewBlockId}`;
        let block = {
            otype: "block",
            oid: PreviewBlockId,
            version: 1,
            meta: {
                view: "preview",
                file: Bounded ? shown(Docs) : Docs,
                ...(Connection ? { connection: Connection } : {}),
            } as Record<string, unknown>,
        };
        mock.mockSetWaveObj(oref, block as unknown as WaveObj);
        if (Connection) {
            mock.mockEnv.connStatus = {
                [Connection]: {
                    connection: Connection,
                    connected: true,
                    error: null,
                    status: "connected",
                    hasconnected: true,
                    activeconnnum: 1,
                    wshenabled: true,
                },
            };
        }
        (getApi() as { getHomeDir: () => string }).getHomeDir = () => Home;
        if (Bounded) {
            mock.mockSetWaveObj(`workspace:${PreviewWorkspaceId}`, {
                otype: "workspace",
                oid: PreviewWorkspaceId,
                version: 1,
                name: "Atlas",
                tabids: [],
                meta: { "molten:project": shown(Root) },
            } as unknown as WaveObj);
        }
        // The system clipboard of the window: what a copy put there, as a list of files and a marker that changes with it.
        const clipboard = { marker: "", files: [] as string[], count: 0 };
        mock.electron.copyFilesToClipboard = async (paths: string[]) => {
            clipboard.count++;
            clipboard.marker = `preview-${clipboard.count}`;
            clipboard.files = paths.map(expandHome);
            return { result: "copied" as const, marker: clipboard.marker };
        };
        mock.electron.readClipboardFiles = async () => ({ marker: clipboard.marker, files: [...clipboard.files] });
        mock.electron.trashItem = async (shownPath: string) => {
            await afterSlowMs();
            const path = expandHome(shownPath);
            const name = path.split("/").pop();
            if (Refused.has(name)) {
                return "denied";
            }
            removeFromFolder(path);
            return Gone.has(name) ? "missing" : "trashed";
        };
        // Opening a folder writes the panel's meta: the mock keeps it on the block object, as the backend does.
        mock.mockEnv.services = {
            object: {
                UpdateObjectMeta: async (_oref: string, meta: Record<string, unknown>) => {
                    const next = { ...block.meta };
                    for (const [key, value] of Object.entries(meta)) {
                        if (value == null) {
                            delete next[key];
                        } else {
                            next[key] = value;
                        }
                    }
                    block = { ...block, meta: next };
                    mock.mockSetWaveObj(oref, block as unknown as WaveObj);
                    return null;
                },
            },
        };
        return makeMockNodeModel({
            nodeId: PreviewNodeId,
            blockId: PreviewBlockId,
            innerRect: { width: Width, height: Height },
            numLeafs: 1,
        });
    }, []);

    // The window's key model is not mounted in the preview: hand the keys to the panel's own handler, as appHandleKeyDown
    // does for the focused block, except while a real text field has them.
    React.useEffect(() => {
        const onKeyDown = keydownWrapper((waveEvent) => {
            const active = document.activeElement as HTMLElement;
            const inField =
                active != null &&
                (active.tagName === "INPUT" || active.tagName === "TEXTAREA") &&
                !active.classList.contains("dummy-focus") &&
                !active.classList.contains("dummy");
            if (inField) {
                return false;
            }
            return getBlockComponentModel(PreviewBlockId)?.viewModel?.keyDownHandler?.(waveEvent) ?? false;
        });
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, []);

    useRpcOverride("FileInfoCommand", async (_client, data: FileData) => statOf(pathOf(data)));
    useRpcOverride("FileJoinCommand", async (_client, paths: string[]) =>
        statOf(pathOf({ path: paths[paths.length - 1] }))
    );
    useRpcOverride("FileDeleteCommand", async (_client, data: CommandDeleteFileData) => {
        await afterSlowMs();
        const path = pathOf(data);
        if (Refused.has(path.split("/").pop())) {
            throw new Error(`cannot delete file "${path}": remove ${path}: permission denied`);
        }
        removeFromFolder(path);
    });
    useRpcOverride("FileTransferCheckCommand", async (_client, data: CommandFileTransferCheckData) => {
        const dest = pathOf({ path: data.desturi });
        const present = new Set((Folders[dest] ?? []).map((entry) => entry.name));
        const seen = new Set<string>();
        const entries: FileTransferCheckEntry[] = data.srcuris.map((srcuri) => {
            const path = pathOf({ path: srcuri });
            const name = path.split("/").pop();
            const found = entryAt(path);
            if (found == null) {
                return { srcuri, name, code: "missing" };
            }
            const kind = found.dir ? "folder" : "file";
            const sameName = seen.has(name);
            seen.add(name);
            const clash = present.has(name);
            return {
                srcuri,
                name,
                kind,
                clash: clash || undefined,
                clashkind: clash ? kind : undefined,
                samename: sameName || undefined,
                replacemerges: (clash && found.dir) || undefined,
                keepname: clash || sameName ? keepBothName(dest, name) : undefined,
            };
        });
        const outside = Bounded && Outside.has(dest.split("/").pop());
        return {
            destpath: shown(dest),
            outside: outside || undefined,
            boundpath: outside ? shown(Root) : undefined,
            entries,
            clashes: entries.filter((entry) => entry.clash === true).length,
        };
    });
    useRpcOverride("FileTransferCommand", async (_client, data: CommandFileTransferData) => {
        const from = pathOf({ path: data.srcuri });
        const to = pathOf({ path: data.desturi });
        const name = from.split("/").pop();
        if (SlowMs > 0 && !(await slowStep(data.token))) {
            return { status: "canceled" };
        }
        const found = entryAt(from);
        if (found == null || Gone.has(name)) {
            return { status: "error", code: "missing" };
        }
        if (Refused.has(name)) {
            return { status: "error", code: "permission" };
        }
        let target = name;
        if ((Folders[to] ?? []).some((entry) => entry.name === name)) {
            if (data.onclash === "skip") {
                return { status: "skipped" };
            }
            if (data.onclash === "keepboth") {
                target = keepBothName(to, name);
            } else if (data.onclash === "replace") {
                Folders[to] = Folders[to].filter((entry) => entry.name !== name);
            } else {
                return { status: "clash" };
            }
        }
        Folders[to] = [...(Folders[to] ?? []), { ...found, name: target }];
        if (data.move) {
            removeFromFolder(from);
        }
        return { status: "done", path: shown(`${to}/${target}`), destpath: shown(to) };
    });
    useRpcOverride("FileTransferCancelCommand", async (_client, data: { token: string }) => {
        CanceledTokens.add(data.token);
    });
    useRpcOverride("FileListCommand", async (_client, data: FileListData) => {
        const path = pathOf(data);
        return (Folders[path] ?? []).map((entry) => infoOf(path, entry));
    });
    useRpcStreamOverride("FileListStreamCommand", async function* (_client, data: FileListData) {
        const path = pathOf(data);
        yield { fileinfo: (Folders[path] ?? []).map((entry) => infoOf(path, entry)) };
    });

    return (
        <div className="flex w-full flex-col gap-2 px-6 py-6" style={{ maxWidth: `calc(${Width} + 3rem)` }}>
            <div className="font-mono text-xs text-muted">
                file panel over an invented folder ({Docs}): click, Cmd or Ctrl click, Shift click, Shift with the
                arrows
            </div>
            <div className="rounded-md border border-border bg-panel p-0" style={{ width: Width, height: Height }}>
                <DndProvider backend={HTML5Backend}>
                    <Block preview={false} nodeModel={nodeModel} />
                </DndProvider>
            </div>
            <MenuHost />
        </div>
    );
}
