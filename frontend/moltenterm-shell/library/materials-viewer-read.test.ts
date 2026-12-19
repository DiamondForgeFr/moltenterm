// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The hook behind a Markdown or data stage (AC5, FR-MAT-019, #3004): whatever goes wrong reading the file, the stage is
// told "failed" and holds no text, and a file left behind leaves none of its text for the next one. The hook runs on a
// small stand-in for React's state and effects: nothing here needs a DOM.

import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
    fetch: vi.fn(),
    rig: {
        slots: [] as { value?: unknown; set?: (v: unknown) => void; deps?: unknown[]; cleanup?: unknown }[],
        cursor: 0,
        pending: [] as (() => void)[],
    },
}));
vi.mock("@/util/fetchutil", () => ({ fetch: env.fetch }));
vi.mock("@/util/endpoints", () => ({ getWebServerEndpoint: () => "http://127.0.0.1:12345" }));
vi.mock("@/util/waveutil", () => ({ formatRemoteUri: (path: string) => path }));
vi.mock("@/app/view/preview/preview-capability", () => ({ leasePreviewResource: vi.fn() }));
vi.mock("react", () => ({
    useState: (initial: unknown) => {
        const slot = (env.rig.slots[env.rig.cursor++] ??= { value: initial });
        slot.set ??= (value) => {
            slot.value = value;
        };
        return [slot.value, slot.set];
    },
    useEffect: (effect: () => unknown, deps: unknown[]) => {
        const slot = (env.rig.slots[env.rig.cursor++] ??= {});
        if (slot.deps != null && deps.every((dep, i) => Object.is(dep, slot.deps[i]))) {
            return;
        }
        slot.deps = deps;
        env.rig.pending.push(() => {
            if (typeof slot.cleanup === "function") {
                slot.cleanup();
            }
            slot.cleanup = effect();
        });
    },
}));

import { LocalText, useLocalText } from "./materials-viewer-hooks";

function render(path: string): LocalText {
    env.rig.cursor = 0;
    const value = useLocalText(path);
    for (const run of env.rig.pending.splice(0)) {
        run();
    }
    return value;
}

async function settled(path: string): Promise<LocalText> {
    let value: LocalText = { status: "loading" };
    await vi.waitFor(
        () => {
            value = render(path);
            expect(value.status).not.toBe("loading");
        },
        { timeout: 30_000 }
    );
    return value;
}

const answer = (body: string, status = 206) => new Response(new TextEncoder().encode(body), { status });

beforeEach(() => {
    env.fetch.mockReset();
    env.rig.slots = [];
    env.rig.cursor = 0;
    env.rig.pending = [];
});

describe("a file the viewer cannot read to the end", () => {
    const Failures: [string, () => void][] = [
        ["the request is refused", () => env.fetch.mockRejectedValue(new TypeError("network down"))],
        ["the request is cancelled", () => env.fetch.mockRejectedValue(new DOMException("aborted", "AbortError"))],
        ["the body breaks off", () => env.fetch.mockResolvedValue(broken())],
        ["the file is gone (404)", () => env.fetch.mockResolvedValue(new Response("nope", { status: 404 }))],
        ["the backend refuses it (403)", () => env.fetch.mockResolvedValue(new Response("no", { status: 403 }))],
        ["the backend fails (500)", () => env.fetch.mockResolvedValue(new Response("oops", { status: 500 }))],
    ];

    function broken() {
        return { ok: true, status: 206, arrayBuffer: () => Promise.reject(new Error("connection reset")) };
    }

    for (const [name, fail] of Failures) {
        it(`is "failed", with no text, when ${name}`, async () => {
            fail();
            expect(render("/work/a.json").status).toBe("loading");
            expect(await settled("/work/a.json")).toStrictEqual({ status: "failed" });
        });
    }

    it("is not failed by a read that went well, and holds the text it read", async () => {
        env.fetch.mockResolvedValue(answer('{"a":1}'));
        expect(render("/work/a.json").status).toBe("loading");
        expect(await settled("/work/a.json")).toEqual({
            status: "ready",
            read: { text: '{"a":1}', truncated: false },
        });
    });

    it("leaves nothing of the file shown before when the next one cannot be read", async () => {
        env.fetch.mockResolvedValueOnce(answer("first file, which holds the words top secret"));
        render("/work/a.txt");
        expect((await settled("/work/a.txt")).status).toBe("ready");

        env.fetch.mockResolvedValue(new Response("nope", { status: 404 }));
        const seen = [render("/work/b.txt")];
        seen.push(await settled("/work/b.txt"));
        expect(seen.map((value) => value.status)).toEqual(["loading", "failed"]);
        expect(JSON.stringify(seen)).not.toContain("top secret");
    });
});
