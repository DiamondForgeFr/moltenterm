// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the sidebar captures of the workspaces are kept so that every view reads them (#2843, FR-SHELL-082). They used
// to be a JSON string of up to 1.5 MB in localStorage, written synchronously after each capture and sent to every
// other view as a storage event. Now each capture is a PNG blob in IndexedDB, written without blocking the page, and a
// view that is not shown does not even read it: a message on a BroadcastChannel only says which workspace has a newer
// one. The page reads a capture synchronously from a small cache of its own (landing on a workspace must not wait for
// a database), which the store fills from the database for the workspaces a view watches.

export type SidebarSnapshot = { url: string; width: number; height: number; at: number };

export type SnapshotRecord = { bytes: ArrayBuffer; mime: string; width: number; height: number; at: number };

export type SnapshotBackend = {
    put(id: string, record: SnapshotRecord): Promise<void>;
    get(id: string): Promise<unknown>;
    keys(): Promise<string[]>;
    remove(ids: readonly string[]): Promise<void>;
};

export type SnapshotNote = { id: string; at: number };

export type SnapshotChannel = {
    post(note: SnapshotNote): void;
    listen(fn: (note: SnapshotNote) => void): () => void;
};

export type SnapshotStoreDeps = {
    backend: SnapshotBackend;
    channel: SnapshotChannel;
    createUrl(blob: Blob): string;
    revokeUrl(url: string): void;
    // Runs fn after ms; the url of a capture that was replaced is revoked later, once whatever showed it has loaded.
    later(fn: () => void, ms: number): void;
    visible(): boolean;
    // Called every time the page becomes visible; returns its stop.
    onVisible(fn: () => void): () => void;
};

// A capture over this size is not kept. A sidebar's PNG is a few hundred kilobytes at most.
export const SnapshotMaxBytes = 4 * 1024 * 1024;
export const SnapshotMime = "image/png";
export const RevokeAfterMs = 5000;

const DbName = "moltenterm-sidebar-snapshots";
const StoreName = "snapshots";
const ChannelName = "moltenterm-sidebar-snapshots";

// What the database answers, checked: a record of another shape is no capture.
export function parseRecord(raw: unknown): SnapshotRecord {
    const r = raw as Partial<SnapshotRecord>;
    if (r == null || !(r.bytes instanceof ArrayBuffer) || r.mime !== SnapshotMime) {
        return null;
    }
    if (r.bytes.byteLength === 0 || r.bytes.byteLength > SnapshotMaxBytes) {
        return null;
    }
    if (!(r.width > 0) || !(r.height > 0) || !Number.isFinite(r.at)) {
        return null;
    }
    return { bytes: r.bytes, mime: r.mime, width: r.width, height: r.height, at: r.at };
}

// The ids of captures whose workspace no longer exists.
export function staleSnapshotIds(ids: readonly string[], workspaceIds: readonly string[]): string[] {
    const live = new Set(workspaceIds);
    return ids.filter((id) => !live.has(id));
}

export class SidebarSnapshotStore {
    deps: SnapshotStoreDeps;
    cache = new Map<string, SidebarSnapshot>();
    watchers = new Map<string, Set<(snap: SidebarSnapshot) => void>>();
    // Watched workspaces that got a newer capture while the page was not visible.
    behind = new Set<string>();
    loading = new Map<string, Promise<void>>();
    saving = new Set<Promise<void>>();
    stops: (() => void)[] = [];

    constructor(deps: SnapshotStoreDeps) {
        this.deps = deps;
        this.stops.push(deps.channel.listen((note) => this.onNote(note)));
        this.stops.push(deps.onVisible(() => this.catchUp()));
    }

    dispose() {
        for (const stop of this.stops.splice(0)) {
            stop();
        }
        for (const snap of this.cache.values()) {
            this.deps.revokeUrl(snap.url);
        }
        this.cache.clear();
        this.watchers.clear();
        this.behind.clear();
    }

    read(id: string): SidebarSnapshot {
        return id ? (this.cache.get(id) ?? null) : null;
    }

    // This view's own capture: the cache holds it at once (false when it is not one that is kept), the database and the
    // other views follow without anything waiting for them.
    publish(id: string, blob: Blob, width: number, height: number, at: number): boolean {
        if (!id || blob == null || blob.size === 0 || blob.size > SnapshotMaxBytes) {
            return false;
        }
        this.keep(id, { url: this.deps.createUrl(blob), width, height, at });
        const saved: Promise<void> = this.save(id, blob, width, height, at).finally(() => this.saving.delete(saved));
        this.saving.add(saved);
        return true;
    }

    // Resolves when every capture published so far is written and announced.
    async idle(): Promise<void> {
        await Promise.all(Array.from(this.saving));
    }

    // Reads a workspace's capture from the database when it is newer than the one in the cache.
    load(id: string): Promise<void> {
        const running = this.loading.get(id);
        if (running != null) {
            return running;
        }
        const run = this.readRecord(id).finally(() => this.loading.delete(id));
        this.loading.set(id, run);
        return run;
    }

    // Tells fn about every newer capture of the workspace, and starts reading the one the database holds.
    watch(id: string, fn: (snap: SidebarSnapshot) => void): () => void {
        let set = this.watchers.get(id);
        if (set == null) {
            set = new Set();
            this.watchers.set(id, set);
        }
        set.add(fn);
        void this.load(id);
        return () => {
            const left = this.watchers.get(id);
            left?.delete(fn);
            if (left?.size === 0) {
                this.watchers.delete(id);
            }
        };
    }

    async prune(workspaceIds: readonly string[]): Promise<void> {
        let stale: string[];
        try {
            stale = staleSnapshotIds(await this.deps.backend.keys(), workspaceIds);
            await this.deps.backend.remove(stale);
        } catch {
            return;
        }
        for (const id of staleSnapshotIds(Array.from(this.cache.keys()), workspaceIds)) {
            this.drop(id);
        }
    }

    // A database that cannot be written leaves the capture in this view's cache: the other views show the likeness.
    private async save(id: string, blob: Blob, width: number, height: number, at: number): Promise<void> {
        try {
            await this.deps.backend.put(id, { bytes: await blob.arrayBuffer(), mime: SnapshotMime, width, height, at });
        } catch {
            return;
        }
        this.deps.channel.post({ id, at });
    }

    private keep(id: string, snap: SidebarSnapshot) {
        const old = this.cache.get(id);
        this.cache.set(id, snap);
        if (old != null) {
            this.deps.later(() => this.deps.revokeUrl(old.url), RevokeAfterMs);
        }
        for (const fn of Array.from(this.watchers.get(id) ?? [])) {
            fn(snap);
        }
    }

    private drop(id: string) {
        const old = this.cache.get(id);
        this.cache.delete(id);
        if (old != null) {
            this.deps.later(() => this.deps.revokeUrl(old.url), RevokeAfterMs);
        }
    }

    private async readRecord(id: string): Promise<void> {
        let record: SnapshotRecord;
        try {
            record = parseRecord(await this.deps.backend.get(id));
        } catch {
            return;
        }
        const have = this.cache.get(id);
        if (record == null || (have != null && have.at >= record.at)) {
            return;
        }
        const blob = new Blob([record.bytes], { type: record.mime });
        this.keep(id, { url: this.deps.createUrl(blob), width: record.width, height: record.height, at: record.at });
    }

    private onNote(note: SnapshotNote) {
        const id = note?.id;
        if (typeof id !== "string" || !Number.isFinite(note.at)) {
            return;
        }
        if (!this.watchers.has(id)) {
            // Nobody here shows it: a copy kept from before would show an old picture when it is watched again.
            this.drop(id);
            return;
        }
        if ((this.cache.get(id)?.at ?? 0) >= note.at) {
            return;
        }
        if (!this.deps.visible()) {
            this.behind.add(id);
            return;
        }
        void this.load(id);
    }

    private catchUp() {
        for (const id of Array.from(this.behind)) {
            this.behind.delete(id);
            if (this.watchers.has(id)) {
                void this.load(id);
            }
        }
    }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function finished(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}

export function idbBackend(factory: IDBFactory): SnapshotBackend {
    let opened: Promise<IDBDatabase> = null;
    const open = () => {
        if (opened == null) {
            opened = new Promise<IDBDatabase>((resolve, reject) => {
                const req = factory.open(DbName, 1);
                req.onupgradeneeded = () => req.result.createObjectStore(StoreName);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
                req.onblocked = () => reject(new Error("blocked"));
            });
            opened.catch(() => {
                opened = null;
            });
        }
        return opened;
    };
    return {
        async put(id, record) {
            const tx = (await open()).transaction(StoreName, "readwrite");
            tx.objectStore(StoreName).put(record, id);
            await finished(tx);
        },
        async get(id) {
            const tx = (await open()).transaction(StoreName, "readonly");
            return await request(tx.objectStore(StoreName).get(id));
        },
        async keys() {
            const tx = (await open()).transaction(StoreName, "readonly");
            const keys = await request(tx.objectStore(StoreName).getAllKeys());
            return keys.filter((k): k is string => typeof k === "string");
        },
        async remove(ids) {
            if (ids.length === 0) {
                return;
            }
            const tx = (await open()).transaction(StoreName, "readwrite");
            for (const id of ids) {
                tx.objectStore(StoreName).delete(id);
            }
            await finished(tx);
        },
    };
}

// For a page without a database (a build under test, a private window): captures live in this view's memory only, and
// the others show the likeness.
export function memoryBackend(): SnapshotBackend {
    const records = new Map<string, SnapshotRecord>();
    return {
        put: async (id, record) => void records.set(id, record),
        get: async (id) => records.get(id),
        keys: async () => Array.from(records.keys()),
        remove: async (ids) => void ids.forEach((id) => records.delete(id)),
    };
}

function liveChannel(): SnapshotChannel {
    if (typeof BroadcastChannel === "undefined") {
        return { post: () => {}, listen: () => () => {} };
    }
    const channel = new BroadcastChannel(ChannelName);
    return {
        post: (note) => channel.postMessage(note),
        listen: (fn) => {
            const onMessage = (e: MessageEvent) => fn(e.data);
            channel.addEventListener("message", onMessage);
            return () => channel.removeEventListener("message", onMessage);
        },
    };
}

function liveDeps(): SnapshotStoreDeps {
    return {
        backend: typeof indexedDB === "undefined" ? memoryBackend() : idbBackend(indexedDB),
        channel: liveChannel(),
        createUrl: (blob) => URL.createObjectURL(blob),
        revokeUrl: (url) => URL.revokeObjectURL(url),
        later: (fn, ms) => {
            setTimeout(fn, ms);
        },
        visible: () => document.visibilityState === "visible",
        onVisible: (fn) => {
            const onChange = () => {
                if (document.visibilityState === "visible") {
                    fn();
                }
            };
            document.addEventListener("visibilitychange", onChange);
            return () => document.removeEventListener("visibilitychange", onChange);
        },
    };
}

let current: SidebarSnapshotStore = null;

export function getSnapshotStore(): SidebarSnapshotStore {
    if (current == null) {
        current = new SidebarSnapshotStore(liveDeps());
    }
    return current;
}

// A store of the caller's own, for a test; null brings the page's own back at the next use.
export function setSnapshotStore(store: SidebarSnapshotStore) {
    current?.dispose();
    current = store;
}
