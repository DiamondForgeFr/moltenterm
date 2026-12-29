// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The ways out of an open ticket that keeps a milestone from being frozen (FR-REL-010 AC-3): Move to the next open
// milestone, Cancel (asked in the row, closed as not planned), Finish (the ticket's page opens), and Move all. Invented
// data only; the calls to the server are the mocks below.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    move: vi.fn(),
    cancel: vi.fn(),
    open: vi.fn(),
    // What useState holds, by the order the component declares its states (working, asking, failure), and the setters.
    values: {} as Record<number, unknown>,
    setters: [] as any[],
    calls: 0,
}));

vi.mock("react", async (original) => ({
    ...(await original<typeof import("react")>()),
    useState: (init: unknown) => {
        const at = m.calls++;
        const setter = vi.fn();
        m.setters[at] = setter;
        return [at in m.values ? m.values[at] : init, setter];
    },
}));
vi.mock("../i18n/i18n", async (original) => {
    const real = await original<typeof import("../i18n/i18n")>();
    return { ...real, useT: () => real.t, useTCount: () => real.tCount };
});
vi.mock("./mission-client", () => ({ missionMoveTickets: m.move, missionCancelTicket: m.cancel }));
vi.mock("../open-web-link", () => ({ openWebLink: m.open }));

import type { GoldFreezePreview } from "./builds-model";
import { FreezeOpenTickets } from "./freeze-open-tickets";

const Preview: GoldFreezePreview = {
    version: "1.2.0",
    line: "rc-1.2.0",
    milestone: "1.2.0",
    commit: "7c2e4b1d0f3a9e8b6c5d4a3b2c1d0e9f8a7b6c5d",
    tickets: [],
    open: [
        { number: 41, title: "An open bug", url: "https://github.com/o/r/issues/41" },
        { number: 43, title: "Another open bug", url: "https://github.com/o/r/issues/43" },
    ],
    opencount: 2,
    moves: [
        { number: 13, title: "1.3.0" },
        { number: 14, title: "2.0.0" },
    ],
};

const onChanged = vi.fn();

function render(preview: GoldFreezePreview = Preview): string {
    m.calls = 0;
    return renderToStaticMarkup(<FreezeOpenTickets dir="/p" preview={preview} onChanged={onChanged} />);
}

function tree(preview: GoldFreezePreview = Preview): any {
    m.calls = 0;
    return FreezeOpenTickets({ dir: "/p", preview, onChanged });
}

// Every element of the tree, whatever prop holds it (the rows hold their buttons in `actions`, the block its bar).
function findAll(node: any, predicate: (node: any) => boolean, out: any[] = []): any[] {
    if (node == null || typeof node !== "object") return out;
    if (Array.isArray(node)) {
        node.forEach((child) => findAll(child, predicate, out));
        return out;
    }
    if (node.props == null) return out;
    if (predicate(node)) out.push(node);
    Object.values(node.props).forEach((value) => findAll(value, predicate, out));
    return out;
}

const byId = (root: any, id: string) => findAll(root, (n) => n.props?.["data-testid"] === id || n.props?.testId === id);

beforeEach(() => {
    m.values = {};
    m.setters = [];
    m.calls = 0;
    for (const fn of [m.move, m.cancel, m.open, onChanged]) fn.mockReset();
});

describe("the open tickets of the milestone to freeze", () => {
    it("lists each ticket with Move, Cancel and Finish, and offers Move all to the next open milestone", () => {
        const html = render();
        expect(html.match(/data-testid="gold-for-release-open"/g)).toHaveLength(2);
        expect(html).toContain("An open bug");
        expect(html).toContain("Another open bug");
        expect(html.match(/data-testid="gold-for-release-move"/g)).toHaveLength(2);
        expect(html.match(/data-testid="gold-for-release-cancel"/g)).toHaveLength(2);
        expect(html.match(/data-testid="gold-for-release-finish"/g)).toHaveLength(2);
        expect(html).toContain("Move all to 1.3.0");
        expect(html).toContain("Moves #41 and its open pull requests to 1.3.0.");
        expect(html).toContain("1.2.0 cannot be frozen while these 2 tickets are open.");
    });

    it("explains Move and Finish under the block, naming the milestone a ticket moves to", () => {
        const html = render();
        expect(html).toContain("Move sends a ticket to 1.3.0, the next open milestone");
        expect(html).toContain("Finish opens the ticket on GitHub, where it advances. The freeze waits for it.");
    });

    it("offers no move, and says why, when no other milestone is open", () => {
        const html = render({ ...Preview, moves: [] });
        expect(html).not.toContain("Move all");
        expect(html).not.toContain("Move sends a ticket");
        expect(html).toContain("No other milestone is open to move it to.");
        const moves = byId(tree({ ...Preview, moves: [] }), "gold-for-release-move");
        expect(moves).toHaveLength(2);
        expect(moves.every((n) => n.props.disabled === true)).toBe(true);
        expect(byId(tree({ ...Preview, moves: [] }), "gold-for-release-move-all")).toHaveLength(0);
        expect(html).toContain("Finish opens the ticket");
    });

    it("never names the release line, a machine or a system", () => {
        const text = render().replace(/<[^>]*>/g, " ");
        expect(text).not.toMatch(/release line/i);
        expect(text).not.toMatch(/\b(mac|macos|windows|finder)\b/i);
    });
});

describe("Move", () => {
    it("moves the ticket to the next open milestone, then reads the milestone again", async () => {
        m.move.mockResolvedValue({ milestone: "1.3.0", moved: [43] });
        byId(tree(), "gold-for-release-move")[1].props.onClick();
        await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1), { timeout: 30_000 });
        expect(m.move).toHaveBeenCalledExactlyOnceWith("/p", 43, "1.3.0", undefined);
        expect(m.setters[0]).toHaveBeenCalledWith(43);
        expect(m.setters[0]).toHaveBeenLastCalledWith(null);
    });

    it("moves every open ticket with Move all", async () => {
        m.move.mockResolvedValue({ milestone: "1.3.0", moved: [41, 43] });
        byId(tree(), "gold-for-release-move-all")[0].props.onClick();
        await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1), { timeout: 30_000 });
        expect(m.move).toHaveBeenCalledExactlyOnceWith("/p", 0, "1.3.0", undefined);
        expect(m.setters[0]).toHaveBeenCalledWith(-1);
    });

    it("says what the server refused, and reads the milestone again all the same", async () => {
        m.move.mockRejectedValue(new Error("could not move #43 to 1.3.0 (moved before: #41)"));
        byId(tree(), "gold-for-release-move-all")[0].props.onClick();
        await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1), { timeout: 30_000 });
        expect(m.setters[2]).toHaveBeenCalledWith("could not move #43 to 1.3.0 (moved before: #41)");
        m.values = { 2: "could not move #43 to 1.3.0 (moved before: #41)" };
        const html = render();
        expect(html).toContain("gold-for-release-exit-failure");
        expect(html).toContain("moved before: #41");
    });
});

describe("Cancel", () => {
    it("asks in the row first, and closes nothing before the answer", () => {
        byId(tree(), "gold-for-release-cancel")[0].props.onClick();
        expect(m.setters[1]).toHaveBeenCalledWith(41);
        expect(m.cancel).not.toHaveBeenCalled();
        m.values = { 1: 41 };
        const html = render();
        expect(html).toContain("Cancel #41? It is closed as “not planned”.");
        expect(html).toContain("Cancel the ticket");
        expect(html).toContain(">No<");
        expect(html.match(/data-testid="gold-for-release-cancel"/g)).toHaveLength(1);
        expect(html.match(/data-testid="gold-for-release-move"/g)).toHaveLength(1);
    });

    it("closes the ticket as not planned once confirmed, then reads the milestone again", async () => {
        m.cancel.mockResolvedValue(undefined);
        m.values = { 1: 41 };
        byId(tree(), "gold-for-release-cancel-go")[0].props.onClick();
        await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1), { timeout: 30_000 });
        expect(m.cancel).toHaveBeenCalledExactlyOnceWith("/p", 41, undefined);
    });

    it("drops the question with No, and cancels nothing", () => {
        m.values = { 1: 41 };
        byId(tree(), "gold-for-release-cancel-no")[0].props.onClick();
        expect(m.setters[1]).toHaveBeenCalledWith(null);
        expect(m.cancel).not.toHaveBeenCalled();
    });
});

describe("Finish and the row", () => {
    it("opens the ticket's page from Finish and from its title", () => {
        const root = tree();
        byId(root, "gold-for-release-finish")[1].props.onClick();
        expect(m.open).toHaveBeenLastCalledWith("https://github.com/o/r/issues/43");
        const titles = findAll(root, (n) => n.props?.["data-testid"] === "gold-for-release-open-issue");
        expect(titles).toHaveLength(2);
        titles[0].props.onClick();
        expect(m.open).toHaveBeenLastCalledWith("https://github.com/o/r/issues/41");
    });
});

describe("while an action works", () => {
    it("cannot be clicked again, and the row shows its loader", () => {
        m.values = { 0: 41 };
        const root = tree();
        for (const id of ["gold-for-release-move", "gold-for-release-cancel"]) {
            expect(byId(root, id).every((n) => n.props.disabled === true)).toBe(true);
        }
        expect(byId(root, "gold-for-release-move-all")[0].props.disabled).toBe(true);
        expect(render()).toContain("domino");
    });
});

describe("the open tickets that keep an RC's public release back (FR-REL-011)", () => {
    const Day = 24 * 60 * 60 * 1000;
    const Release = {
        version: "1.2.0",
        milestone: "1.2.0",
        opencount: 2,
        moves: [{ number: 13, title: "1.3.0" }],
        open: [
            {
                number: 41,
                title: "An old bug",
                url: "https://github.com/o/r/issues/41",
                createdat: new Date(Date.now() - 20 * Day).toISOString(),
                assignees: ["alice", "bob"],
            },
            {
                number: 43,
                title: "A fresh one",
                url: "https://github.com/o/r/issues/43",
                createdat: new Date(Date.now() - Day).toISOString(),
            },
        ],
    };
    const releaseTree = (): any => {
        m.calls = 0;
        return FreezeOpenTickets({ dir: "/p", preview: Release, onChanged, release: { version: "1.2.0" } });
    };
    const releaseHtml = (): string => {
        m.calls = 0;
        return renderToStaticMarkup(
            <FreezeOpenTickets dir="/p" preview={Release} onChanged={onChanged} release={{ version: "1.2.0" }} />
        );
    };

    it("says the release waits, names the milestone, and lists each ticket with who is on it and since when", () => {
        const html = releaseHtml();
        expect(html.match(/data-testid="ships-open-open"/g)).toHaveLength(2);
        expect(html).toContain("Blocks the release");
        expect(html).toContain(
            "Milestone 1.2.0 has 2 open tickets: the release waits until each is moved, cancelled or finished."
        );
        expect(html).toContain("alice, bob on it");
        expect(html).toContain("nobody on it");
        expect(html).toContain("a candidate can still leave");
        expect(html).not.toContain("gold-for-release");
    });

    it("moves, cancels and moves all in the milestone of the open RC, which it names to the engine", async () => {
        m.move.mockResolvedValue({ milestone: "1.3.0", moved: [43] });
        byId(releaseTree(), "ships-open-move")[1].props.onClick();
        await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1), { timeout: 30_000 });
        expect(m.move).toHaveBeenCalledExactlyOnceWith("/p", 43, "1.3.0", "1.2.0");
        m.move.mockClear();
        onChanged.mockClear();
        byId(releaseTree(), "ships-open-move-all")[0].props.onClick();
        await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1), { timeout: 30_000 });
        expect(m.move).toHaveBeenCalledExactlyOnceWith("/p", 0, "1.3.0", "1.2.0");
        onChanged.mockClear();
        m.cancel.mockResolvedValue(undefined);
        m.values = { 1: 41 };
        byId(releaseTree(), "ships-open-cancel-go")[0].props.onClick();
        await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1), { timeout: 30_000 });
        expect(m.cancel).toHaveBeenCalledExactlyOnceWith("/p", 41, "1.2.0");
    });

    it("opens the ticket's page from Finish, and never names the release line, a machine or a system", () => {
        byId(releaseTree(), "ships-open-finish")[0].props.onClick();
        expect(m.open).toHaveBeenLastCalledWith("https://github.com/o/r/issues/41");
        const text = releaseHtml().replace(/<[^>]*>/g, " ");
        expect(text).not.toMatch(/release line/i);
        expect(text).not.toMatch(/\b(mac|macos|windows|finder)\b/i);
    });
});
