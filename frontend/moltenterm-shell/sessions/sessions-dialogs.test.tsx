// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The sessions' dialogs when a restart would lose what an agent was started with (#3041): nothing restarts before the developer
// read it and agreed, and his answer goes for that session and what the question told, nothing else. Invented sessions only.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import { bulkItems, type BulkResult } from "./sessions-bulk";
import { BulkDialog, UpdateSessionDialog } from "./sessions-dialogs";
import type { DurableSession } from "./sessions-model";

const m = vi.hoisted(() => ({
    // What useState holds, by the order the dialog declares its states, and the setters it was given.
    values: {} as Record<number, unknown>,
    setters: [] as any[],
    calls: 0,
    buttons: [] as any[],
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
    return { ...real, useT: () => real.t };
});
vi.mock("../dialog-frame", () => ({
    DialogFrame: ({ title, subtitle, children, buttons }: any) => (
        <section data-title={title} data-subtitle={subtitle}>
            {children}
            {buttons}
        </section>
    ),
}));
vi.mock("../suite/button", () => ({
    MoltenButton: (props: any) => {
        m.buttons.push(props);
        return <button aria-label={props["aria-label"]}>{props.children}</button>;
    },
}));

setTestMatrix();

const Losses = ["run:200:4000", "option:--disallowedTools"];
const Asked = {
    status: "needconfirm",
    message: "raw",
    messagetext: { code: "termupdate.restart.options", vars: { agent: "Claude Code", options: "--disallowedTools" } },
    losses: Losses,
};

function session(id: string): DurableSession {
    return {
        id,
        shortid: id,
        connection: "",
        connstate: "connected",
        workspaceorder: 0,
        shown: true,
        canshow: true,
        canend: true,
        workspaceid: "ws1",
        workspacename: "Work",
        blockid: `block-${id}`,
        agent: "claude",
        agentname: "Claude Code",
        agentstate: "idle",
        command: "claude",
    };
}

function render(element: React.ReactElement, values: Record<number, unknown> = {}): string {
    m.values = values;
    m.setters = [];
    m.buttons = [];
    m.calls = 0;
    return renderToStaticMarkup(element);
}

const pressed = (label: string) => m.buttons.find((b) => [b.children].flat().includes(label));

beforeEach(() => {
    m.values = {};
});

describe("updating one session", () => {
    // Its states: busy, error, question.
    const dialog = (onUpdate: (accepted?: string[]) => Promise<any>) => (
        <UpdateSessionDialog session={session("a")} home="/home/me" onKeep={() => {}} onUpdate={onUpdate} />
    );

    it("stays open with the question when the update would lose something", async () => {
        const onUpdate = vi.fn(async () => Asked);
        expect(render(dialog(onUpdate))).not.toContain("session-update-losses");
        await m.buttons.at(-1).onClick();
        await vi.waitFor(() => expect(m.setters[2]).toHaveBeenCalledWith(Asked), { timeout: 30_000 });
        expect(onUpdate).toHaveBeenCalledWith(undefined);
        expect(m.setters[0]).toHaveBeenLastCalledWith(false);
    });

    it("says it, and goes on with what it said only", async () => {
        const onUpdate = vi.fn(async () => null);
        const html = render(dialog(onUpdate), { 2: Asked });
        expect(html).toContain("session-update-losses");
        expect(html).toMatch(/data-option-name="">--disallowedTools/);
        await pressed("Restart anyway").onClick();
        await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledWith(Losses), { timeout: 30_000 });
    });
});

describe("restarting several sessions", () => {
    // Its states: phase, command, mode, results, done, answering, frozen.
    const asks: BulkResult = { id: "b", kind: "asks", message: "It loses --disallowedTools.", losses: Losses };
    const done: BulkResult = { id: "a", kind: "done", message: "Restarted." };
    const items = bulkItems("restart", [session("a"), session("b")]);
    const state = { 0: "results", 2: "plan", 3: { a: done, b: asks }, 4: [done, asks], 6: items };
    const dialog = (run: any) => (
        <BulkDialog action="restart" sessions={[]} home="/home/me" onClose={() => {}} run={run} />
    );

    it("asks on the line of the session concerned, and restarts that one alone", async () => {
        const run = vi.fn(async () => [{ id: "b", kind: "done", message: "Restarted." }]);
        const html = render(dialog(run), state);
        const [first, second] = html.split('data-bulk-row="').slice(1);
        expect(first).not.toContain("Restart anyway");
        expect(second.replace(/<[^>]*>/g, "")).toContain("It loses --disallowedTools.");
        expect(second).toContain("data-option-name");
        expect(second).toContain("Restart anyway");
        const button = pressed("Restart anyway");
        expect(button["aria-label"]).toBeTruthy();
        button.onClick();
        await vi.waitFor(() => expect(m.setters[5]).toHaveBeenLastCalledWith(null), { timeout: 30_000 });
        expect(run).toHaveBeenCalledTimes(1);
        const [sent, options] = run.mock.calls[0] as any[];
        expect(sent.map((i: any) => i.session.id)).toEqual(["b"]);
        expect(options).toMatchObject({ mode: "plan", accepted: Losses });
        expect(
            m.setters[4].mock.calls
                .at(-1)[0]([done, asks])
                .map((r: BulkResult) => r.kind)
        ).toEqual(["done", "done"]);
    });

    it("offers it once the run is over, not during it", () => {
        expect(render(dialog(vi.fn()), { ...state, 0: "running" })).not.toContain("Restart anyway");
        render(dialog(vi.fn()), { ...state, 5: "b" });
        expect(pressed("Restart anyway").disabled).toBe(true);
    });
});
