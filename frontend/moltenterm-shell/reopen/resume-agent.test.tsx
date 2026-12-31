// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A reopened terminal resumes the agent it held (#3177): at once when the command loses nothing, on the developer's yes when
// it does not repeat the options the agent was started with.

import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ calls: [] as string[], refuseMeta: false }));
const buttons = vi.hoisted(() => [] as Record<string, any>[]);

vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));
vi.mock("@/app/store/wshclientapi", () => ({
    RpcApi: {
        SetMetaCommand: async (_client: unknown, data: { oref: string; meta: Record<string, unknown> }) => {
            if (app.refuseMeta) {
                throw new Error("refused");
            }
            app.calls.push(`meta ${data.oref} ${JSON.stringify(data.meta)}`);
        },
    },
}));
vi.mock("../palette/palette-actions", () => ({
    typeCommandWhenReady: async (blockId: string, command: string) => {
        app.calls.push(`type ${blockId} ${command}`);
        return true;
    },
}));
vi.mock("../i18n/i18n", async (original) => {
    const real = await original<typeof import("../i18n/i18n")>();
    return { ...real, useT: () => real.t };
});
vi.mock("../suite/button", async (original) => {
    const real = await original<typeof import("../suite/button")>();
    return {
        ...real,
        MoltenButton: (props: any) => {
            buttons.push(props);
            return <real.MoltenButton {...props} />;
        },
    };
});
vi.mock("../dialog-frame", () => ({
    DialogFrame: ({ title, children, buttons }: any) => (
        <section data-title={title}>
            {children}
            <footer>{buttons}</footer>
        </section>
    ),
}));

import { readResumeAgent, ResumeAgent } from "./reopen-model";
import { ResumeAgentDialog, ResumeAgentHost, ResumeAgents } from "./resume-agent";

const Command = "claude --resume 0a1b2c3d-1111-2222-3333-444455556666";
const Plain: ResumeAgent = { agent: "claude", name: "Olivia", command: Command };
const Losing: ResumeAgent = {
    ...Plain,
    losses: "raw",
    lossestext: {
        code: "termupdate.resume.onlylimit",
        vars: { agent: "Claude Code", option: "--disallowedTools" },
    },
};
const cleared = (id: string) => `meta block:${id} {"molten:reopenagent":null}`;

const model = ResumeAgents.getInstance();
const waiting = () => globalStore.get(model.waitingAtom);

beforeEach(() => {
    app.calls = [];
    app.refuseMeta = false;
    model.settled.clear();
    globalStore.set(model.waitingAtom, []);
});

describe("a terminal reopened with its agent", () => {
    it("resumes it at once, and once, when nothing is lost", async () => {
        model.came("b1", Plain);
        model.came("b1", Plain);
        await vi.waitFor(() => expect(app.calls).toHaveLength(2));
        expect(app.calls).toEqual([cleared("b1"), `type b1 ${Command}`]);
        expect(waiting()).toEqual([]);
    });

    it("types nothing before the developer answers, then resumes on their yes", async () => {
        model.came("b1", Losing);
        expect(waiting()).toEqual(["b1"]);
        expect(app.calls).toEqual([]);
        await model.settle("b1", Command);
        expect(app.calls).toEqual([cleared("b1"), `type b1 ${Command}`]);
        model.came("b1", Losing);
        await model.settle("b1", Command);
        expect(waiting()).toEqual([]);
        expect(app.calls).toHaveLength(2);
    });

    it("leaves the terminal at its prompt when they cancel", async () => {
        model.came("b1", Losing);
        await model.settle("b1", "");
        expect(app.calls).toEqual([cleared("b1")]);
        expect(waiting()).toEqual([]);
    });

    it("asks one terminal at a time", async () => {
        model.came("b1", Losing);
        model.came("b2", Losing);
        const shown = (id: string) =>
            renderToStaticMarkup(
                <Provider store={globalStore}>
                    <ResumeAgentHost blockId={id} value={Losing} />
                </Provider>
            ) !== "";
        expect([shown("b1"), shown("b2")]).toEqual([true, false]);
        await model.settle("b1", "");
        expect([shown("b1"), shown("b2")]).toEqual([false, true]);
        model.left("b2");
        expect(waiting()).toEqual([]);
    });

    it("does not type a command it could not forget", async () => {
        app.refuseMeta = true;
        await expect(model.settle("b1", Command)).rejects.toThrow("refused");
        expect(app.calls).toEqual([]);
    });
});

describe("the question", () => {
    const draw = (agent: ResumeAgent) =>
        renderToStaticMarkup(<ResumeAgentDialog agent={agent} onResume={() => {}} onCancel={() => {}} />);

    it("names the option lost, says what comes of it, and leaves the focus on Cancel", () => {
        const html = draw(readResumeAgent(JSON.parse(JSON.stringify(Losing))));
        expect(html.replace(/<[^>]*>/g, "")).toContain(
            "The resume command does not repeat --disallowedTools: Claude Code may then do more than before."
        );
        expect(html).toContain('data-title="Resume Olivia?"');
        expect(html).toContain(Command);
        const [cancel, go] = html.split("<footer>")[1].split("</button>");
        expect(cancel).toContain("autofocus");
        expect(go).not.toContain("autofocus");
        expect(go).toContain("Resume Olivia");
    });

    it("lets the command be taken along: it can be selected, and one press copies exactly it", async () => {
        const writeText = vi.fn(async () => {});
        vi.stubGlobal("navigator", { clipboard: { writeText } });
        try {
            buttons.length = 0;
            expect(draw(Losing)).toMatch(new RegExp(`<pre class="[^"]*select-text[^"]*">${Command}</pre>`));
            expect(draw(Losing)).toContain("copy this command before you cancel, then start Olivia again");
            const copy = buttons.find((b) => b["data-testid"] === "molten-resume-copy");
            expect(copy["aria-label"]).toBe("Copy the command");
            copy.onClick();
            await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(Command));
            expect(app.calls).toEqual([]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("shows wavesrv's English for a sentence this window does not know", () => {
        expect(draw({ ...Losing, lossestext: { code: "termupdate.resume.later" } })).toContain("raw");
    });
});
