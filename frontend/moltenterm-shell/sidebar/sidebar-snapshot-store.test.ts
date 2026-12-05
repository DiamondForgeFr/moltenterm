// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the sidebar captures are kept so that every view reads them (#2843): in a database written without blocking the
// page, with a message to the other views that only says which workspace has a newer one. A fake database, channel and
// page; the real database wrapper is run against a fake of the IndexedDB calls it makes.

import { describe, expect, it } from "vitest";
import {
    idbBackend,
    memoryBackend,
    RevokeAfterMs,
    SidebarSnapshotStore,
    SnapshotMaxBytes,
    type SnapshotNote,
    type SnapshotRecord,
} from "./sidebar-snapshot-store";

function png(tag: string, size = 3): Blob {
    return Object.assign(new Blob([new Uint8Array(size).fill(7)], { type: "image/png" }), { tag });
}

// Two views of the app: each has its own store and cache; the database is shared and a message reaches the other.
function makeApp(views = 2) {
    const backend = memoryBackend();
    const listeners = new Set<{ owner: number; fn: (note: SnapshotNote) => void }>();
    const posted: SnapshotNote[] = [];
    const stores: SidebarSnapshotStore[] = [];
    const pages: { visible: boolean; onVisible: Set<() => void>; revoked: string[]; later: (() => void)[] }[] = [];
    for (let i = 0; i < views; i++) {
        const page = {
            visible: true,
            onVisible: new Set<() => void>(),
            revoked: [] as string[],
            later: [] as (() => void)[],
        };
        pages.push(page);
        stores.push(
            new SidebarSnapshotStore({
                backend,
                channel: {
                    post: (note) => {
                        posted.push(note);
                        for (const l of Array.from(listeners)) {
                            if (l.owner !== i) l.fn(note);
                        }
                    },
                    listen: (fn) => {
                        const entry = { owner: i, fn };
                        listeners.add(entry);
                        return () => listeners.delete(entry);
                    },
                },
                // A blob read back from the database has no tag: its url says its size, which tells it from the others.
                createUrl: (blob) => "blob:" + ((blob as any).tag ?? `read-${blob.size}`),
                revokeUrl: (url) => page.revoked.push(url),
                later: (fn) => page.later.push(fn),
                visible: () => page.visible,
                onVisible: (fn) => {
                    page.onVisible.add(fn);
                    return () => page.onVisible.delete(fn);
                },
            })
        );
    }
    const show = (view: number) => {
        pages[view].visible = true;
        for (const fn of Array.from(pages[view].onVisible)) fn();
    };
    return { backend, stores, pages, posted, show };
}

describe("a capture published by a view (#2843)", () => {
    it("is in its own cache at once, and saved and announced without anything waiting for it", async () => {
        const { stores, backend, posted } = makeApp();
        expect(stores[0].publish("ws-a", png("one"), 256, 900, 10)).toBe(true);
        expect(stores[0].read("ws-a")).toEqual({ url: "blob:one", width: 256, height: 900, at: 10 });
        expect(await backend.keys()).toEqual([]);
        expect(posted).toEqual([]);
        await stores[0].idle();
        expect(await backend.keys()).toEqual(["ws-a"]);
        const record = (await backend.get("ws-a")) as SnapshotRecord;
        expect(record).toMatchObject({ mime: "image/png", width: 256, height: 900, at: 10 });
        expect(record.bytes.byteLength).toBe(3);
        expect(posted).toEqual([{ id: "ws-a", at: 10 }]);
    });

    it("is refused when it is empty or beyond what is kept", () => {
        const { stores } = makeApp();
        expect(stores[0].publish("ws-a", png("none", 0), 256, 900, 1)).toBe(false);
        expect(stores[0].publish("ws-a", png("big", SnapshotMaxBytes + 1), 256, 900, 1)).toBe(false);
        expect(stores[0].publish("", png("x"), 256, 900, 1)).toBe(false);
        expect(stores[0].read("ws-a")).toBeNull();
    });

    it("replaces the one before it and revokes that one's address a moment later, once whatever showed it has loaded", () => {
        const { stores, pages } = makeApp();
        stores[0].publish("ws-a", png("one"), 256, 900, 10);
        stores[0].publish("ws-a", png("two"), 256, 900, 20);
        expect(stores[0].read("ws-a").url).toBe("blob:two");
        expect(pages[0].revoked).toEqual([]);
        expect(RevokeAfterMs).toBeGreaterThan(0);
        pages[0].later.forEach((fn) => fn());
        expect(pages[0].revoked).toEqual(["blob:one"]);
    });

    it("keeps working from its own cache when the database cannot be written", async () => {
        const backend = memoryBackend();
        backend.put = async () => {
            throw new Error("quota");
        };
        const posted: SnapshotNote[] = [];
        const store = new SidebarSnapshotStore({
            backend,
            channel: { post: (n) => posted.push(n), listen: () => () => {} },
            createUrl: (b) => "blob:" + (b as any).tag,
            revokeUrl: () => {},
            later: () => {},
            visible: () => true,
            onVisible: () => () => {},
        });
        expect(store.publish("ws-a", png("one"), 256, 900, 10)).toBe(true);
        await store.idle();
        expect(store.read("ws-a")?.url).toBe("blob:one");
        expect(posted).toEqual([]);
    });
});

describe("a view that shows a neighbour's capture (#2843)", () => {
    it("reads the one the database holds, and is told about each newer one", async () => {
        const { stores } = makeApp();
        const seen: string[] = [];
        stores[0].publish("ws-b", png("first"), 256, 900, 10);
        await stores[0].idle();
        const stop = stores[1].watch("ws-b", (snap) => seen.push(snap.url));
        await stores[1].load("ws-b");
        expect(seen).toEqual(["blob:read-3"]);
        expect(stores[1].read("ws-b")).toMatchObject({ width: 256, height: 900, at: 10 });
        stores[0].publish("ws-b", png("second", 5), 256, 900, 20);
        await stores[0].idle();
        await stores[1].load("ws-b");
        expect(seen).toEqual(["blob:read-3", "blob:read-5"]);
        stop();
    });

    it("does not read a capture that is not newer than the one it has", async () => {
        const { stores, backend } = makeApp();
        stores[0].publish("ws-b", png("new"), 256, 900, 50);
        await stores[0].idle();
        stores[1].watch("ws-b", () => {});
        await stores[1].load("ws-b");
        const have = stores[1].read("ws-b");
        await backend.put("ws-b", {
            bytes: new Uint8Array(9).buffer,
            mime: "image/png",
            width: 256,
            height: 900,
            at: 40,
        });
        await stores[1].load("ws-b");
        expect(stores[1].read("ws-b")).toBe(have);
    });

    it("leaves what the database answers alone when it is not a capture", async () => {
        const { stores, backend } = makeApp();
        await backend.put("ws-b", {
            bytes: "data:image/png;base64,AAA",
            mime: "image/png",
            width: 1,
            height: 1,
            at: 1,
        } as any);
        stores[1].watch("ws-b", () => {});
        await stores[1].load("ws-b");
        expect(stores[1].read("ws-b")).toBeNull();
    });

    it("reads nothing while the page is not shown, and catches up when it is", async () => {
        const { stores, pages, show } = makeApp();
        stores[0].publish("ws-b", png("first"), 256, 900, 10);
        await stores[0].idle();
        stores[1].watch("ws-b", () => {});
        await stores[1].load("ws-b");
        pages[1].visible = false;
        stores[0].publish("ws-b", png("second", 5), 256, 900, 20);
        await stores[0].idle();
        await stores[1].idle();
        expect(stores[1].read("ws-b")).toMatchObject({ at: 10 });
        show(1);
        await stores[1].load("ws-b");
        expect(stores[1].read("ws-b")).toMatchObject({ at: 20 });
    });

    it("forgets an unwatched workspace's copy when a newer one is announced, so an old picture never shows again", async () => {
        const { stores } = makeApp();
        stores[0].publish("ws-b", png("first"), 256, 900, 10);
        await stores[0].idle();
        const stop = stores[1].watch("ws-b", () => {});
        await stores[1].load("ws-b");
        stop();
        expect(stores[1].read("ws-b")).not.toBeNull();
        stores[0].publish("ws-b", png("second", 5), 256, 900, 20);
        await stores[0].idle();
        expect(stores[1].read("ws-b")).toBeNull();
    });

    it("stops telling a watcher that went away", async () => {
        const { stores } = makeApp();
        const seen: string[] = [];
        const stop = stores[1].watch("ws-b", (snap) => seen.push(snap.url));
        stop();
        stores[0].publish("ws-b", png("first"), 256, 900, 10);
        await stores[0].idle();
        await stores[1].load("ws-b");
        expect(seen).toEqual([]);
    });
});

describe("the captures of workspaces that are gone (#2843)", () => {
    it("are dropped from the database and from the cache, and only those", async () => {
        const { stores, backend } = makeApp();
        stores[0].publish("ws-a", png("a"), 256, 900, 1);
        stores[0].publish("ws-b", png("b"), 256, 900, 2);
        stores[0].publish("ws-c", png("c"), 256, 900, 3);
        await stores[0].idle();
        await stores[0].prune(["ws-a", "ws-c"]);
        expect((await backend.keys()).sort()).toEqual(["ws-a", "ws-c"]);
        expect(stores[0].read("ws-b")).toBeNull();
        expect(stores[0].read("ws-a")).not.toBeNull();
    });

    it("leaves everything alone when the database cannot be read", async () => {
        const { stores, backend } = makeApp();
        stores[0].publish("ws-a", png("a"), 256, 900, 1);
        await stores[0].idle();
        backend.keys = async () => {
            throw new Error("closed");
        };
        await stores[0].prune([]);
        expect(stores[0].read("ws-a")).not.toBeNull();
    });
});

// The real database wrapper, against a fake of the few IndexedDB calls it makes: requests answer on a later turn, as
// they do in a page.
function fakeIndexedDb() {
    const stores = new Map<string, Map<string, unknown>>();
    const opens: { name: string; version: number }[] = [];
    const later = (fn: () => void) => void Promise.resolve().then(fn);
    const request = <T>(result: () => T) => {
        const req: any = { result: undefined, error: null, onsuccess: null, onerror: null };
        later(() => {
            req.result = result();
            req.onsuccess?.();
        });
        return req as IDBRequest<T>;
    };
    const objectStore = (data: Map<string, unknown>, pending: (() => void)[]) => ({
        put: (value: unknown, key: string) => {
            pending.push(() => data.set(key, value));
            return request(() => key);
        },
        get: (key: string) => request(() => data.get(key)),
        delete: (key: string) => {
            pending.push(() => data.delete(key));
            return request(() => undefined);
        },
        getAllKeys: () => request(() => Array.from(data.keys())),
    });
    const db = {
        transaction: (name: string) => {
            const pending: (() => void)[] = [];
            const tx: any = { oncomplete: null, onerror: null, onabort: null, error: null };
            tx.objectStore = () => objectStore(stores.get(name), pending);
            later(() =>
                later(() => {
                    pending.forEach((fn) => fn());
                    tx.oncomplete?.();
                })
            );
            return tx;
        },
        createObjectStore: (name: string) => stores.set(name, new Map()),
    };
    const factory = {
        open: (name: string, version: number) => {
            opens.push({ name, version });
            const req: any = { result: { ...db, createObjectStore: db.createObjectStore }, error: null };
            later(() => {
                req.onupgradeneeded?.();
                req.onsuccess?.();
            });
            return req;
        },
    };
    return { factory: factory as unknown as IDBFactory, stores, opens };
}

describe("the database of the captures (#2843)", () => {
    it("opens its own database once, and writes, reads, lists and removes the captures by workspace", async () => {
        const { factory, opens } = fakeIndexedDb();
        const backend = idbBackend(factory);
        const record: SnapshotRecord = {
            bytes: new Uint8Array([1, 2]).buffer,
            mime: "image/png",
            width: 256,
            height: 900,
            at: 5,
        };
        await backend.put("ws-a", record);
        await backend.put("ws-b", { ...record, at: 6 });
        expect(await backend.get("ws-a")).toEqual(record);
        expect((await backend.keys()).sort()).toEqual(["ws-a", "ws-b"]);
        await backend.remove(["ws-a"]);
        expect(await backend.keys()).toEqual(["ws-b"]);
        expect(await backend.get("ws-a")).toBeUndefined();
        expect(opens).toHaveLength(1);
        expect(opens[0].name).toContain("sidebar-snapshots");
    });

    it("tries to open again after a failure", async () => {
        let attempts = 0;
        const factory = {
            open: () => {
                attempts++;
                const req: any = { error: new Error("denied") };
                void Promise.resolve().then(() => req.onerror?.());
                return req;
            },
        } as unknown as IDBFactory;
        const backend = idbBackend(factory);
        await expect(backend.keys()).rejects.toThrow("denied");
        await expect(backend.keys()).rejects.toThrow("denied");
        expect(attempts).toBe(2);
    });
});
