// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The dialog that gives the selected files to an agent (FR-FILE-006 AC-13..17, TC-FILE-009), drawn from the state it is
// given: what the developer sees before Send, whatever wavesrv answered. Synthetic agents and files; rendered to markup,
// no clock. The frame portals into the body in the app; here it is drawn in place.

import { atom } from "jotai";
import { createStore } from "jotai/vanilla";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (importOriginal) => {
    const actual = await importOriginal<typeof import("react-dom")>();
    return { ...actual, createPortal: (node: React.ReactNode) => node };
});

import type { AgentStateInfo, AgentStatesData } from "../agent-state-model";
import { I18nModel } from "../i18n/i18n";
import type { GiveClient } from "./give-client";
import { GiveDialog, GiveDialogView, ignoreRepeat, type GiveViewProps } from "./give-dialog";
import { GiveHostModel } from "./give-host-model";
import { composeMessage, giveAgentRows, tabAgentsAtom, visibleMessage, type GiveFileStatus } from "./give-model";

beforeAll(() => {
    vi.stubGlobal("document", { body: {} });
});

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

const Docs = "/home/sam/atlas/docs";

function agent(blockid: string, firstname: string, state: AgentStateInfo["state"] = "idle"): AgentStateInfo {
    return { blockid, firstname, agent: "claude", agentname: "Claude Code", state, version: 1 };
}

function files(...names: string[]): GiveViewProps["files"] {
    return names.map((name) => ({ path: `${Docs}/${name}`, status: "ok" as GiveFileStatus }));
}

const Noop = () => {};

function view(over: Partial<GiveViewProps> = {}): GiveViewProps {
    const rows = giveAgentRows([agent("b1", "Albane")], null);
    return {
        count: 3,
        files: files("api-notes.md", "architecture.md", "changelog.md"),
        home: "/home/sam",
        remote: false,
        instruction: "",
        rows,
        chosenId: null,
        scope: null,
        outside: 0,
        checkFailed: false,
        blocked: "need",
        length: 0,
        limit: 4000,
        preview: "…\nFiles:",
        open: false,
        sending: false,
        refusal: null,
        typed: null,
        onInstruction: Noop,
        onChoose: Noop,
        onToggle: Noop,
        onSend: Noop,
        onClose: Noop,
        ...over,
    };
}

function html(over: Partial<GiveViewProps> = {}): string {
    return renderToStaticMarkup(<GiveDialogView {...view(over)} />);
}

function sendButton(markup: string): string {
    return markup.match(/<button[^>]*data-testid="give-send"[^>]*>/)[0];
}

describe("the dialog when it opens", () => {
    const client: GiveClient = { check: vi.fn(), give: vi.fn() };

    function opened(agents: AgentStateInfo[], paths = [`${Docs}/api-notes.md`, `${Docs}/changelog.md`]): string {
        const model = new GiveHostModel("panel-1", { store: createStore(), loadClient: async () => client });
        void model.open(paths, "");
        return renderToStaticMarkup(
            <GiveDialog
                model={model}
                draft={model.draft}
                scope={null}
                agents={agents}
                home="/home/sam"
                client={client}
            />
        );
    }

    it("lists the files as the panel sends them, with the home folder as ~", () => {
        const markup = opened([agent("b1", "Albane")], ["~/atlas/docs/api-notes.md", "~/atlas/docs/"]);
        expect(markup).toContain("api-notes.md");
        expect(markup).toContain("~/atlas/docs");
        expect(markup.match(/data-testid="give-file"/g)).toHaveLength(2);
        expect(markup).toContain('data-tip="~/atlas/docs/api-notes.md"');
    });

    it("is empty and chooses nothing for the developer, even with a single agent that can receive", () => {
        const markup = opened([agent("b1", "Albane")]);
        expect(markup).toMatch(/<textarea[^>]*data-testid="give-instruction"[^>]*><\/textarea>/);
        expect(markup).not.toContain("placeholder");
        expect(markup).not.toMatch(/<input[^>]*checked/);
        expect(sendButton(markup)).toContain("disabled");
        expect(markup).toContain("Write what the agent should do, and pick an agent");
        expect(client.give).not.toHaveBeenCalled();
    });

    it("lists the agents it is given, each one chosen by the developer alone", () => {
        const markup = opened([agent("b1", "Albane"), agent("b2", "Hector", "working")]);
        expect(markup.match(/type="radio"/g)).toHaveLength(2);
        expect(markup).not.toMatch(/<input[^>]*checked/);
    });
});

describe("the empty dialog", () => {
    it("titles itself with the count, lists the files with their folder and names the field neutrally", () => {
        const markup = html();
        expect(markup).toContain("Give 3 items to an agent");
        expect(markup.match(/data-testid="give-file"/g)).toHaveLength(3);
        expect(markup).toContain("api-notes.md");
        expect(markup).toContain("~/atlas/docs");
        expect(markup).toContain("What should the agent do with these files?");
        expect(markup).toMatch(/<label for="([^"]+)"[^>]*>What should the agent do/);
    });

    it("writes nothing for the developer: no text in the field, no placeholder, no suggestion, no agent chosen", () => {
        const markup = html();
        expect(markup).toMatch(/<textarea[^>]*data-testid="give-instruction"[^>]*><\/textarea>/);
        expect(markup).not.toContain("placeholder");
        expect(markup).not.toContain("list=");
        expect(markup).toContain('autoComplete="off"');
        expect(markup).not.toMatch(/<input[^>]*checked/);
        expect(markup).not.toContain('data-selected=""');
    });

    it("keeps Send off, with the tip that says what it waits for", () => {
        const markup = html();
        expect(sendButton(markup)).toContain("disabled");
        expect(markup).toContain("Write what the agent should do, and pick an agent");
    });

    it("says what it checks while wavesrv has not answered", () => {
        const markup = html({
            blocked: "checking",
            instruction: "Compare these",
            chosenId: "b1",
        });
        expect(sendButton(markup)).toContain("disabled");
        expect(markup).toContain("Checking the files and the agents");
    });
});

describe("the filled dialog", () => {
    const filled = view({ instruction: "Compare these docs with the code", chosenId: "b1", blocked: null });

    it("shows the developer's own words and the agent they chose, and turns Send on", () => {
        const markup = renderToStaticMarkup(<GiveDialogView {...filled} />);
        expect(markup).toContain(">Compare these docs with the code</textarea>");
        expect(markup.match(/<input[^>]*value="b1"[^>]*>/)[0]).toContain('checked=""');
        expect(sendButton(markup)).not.toContain("disabled");
        expect(markup).not.toContain("Write what the agent should do, and pick an agent");
    });

    it("says where it will be typed, and promises only what is known: sent once when the prompt is free", () => {
        const markup = renderToStaticMarkup(<GiveDialogView {...filled} />);
        expect(markup).toContain(
            "Typed into the prompt of Albane, and sent once if it is free. If not, it stays typed there and you are told."
        );
        expect(markup).not.toContain("then submitted once");
    });

    it("folds what the agent receives, and shows exactly that text when opened", () => {
        const closed = renderToStaticMarkup(<GiveDialogView {...filled} />);
        expect(closed).toContain('aria-expanded="false"');
        expect(closed).not.toContain("give-preview");
        const message = composeMessage("Compare these docs with the code", [
            `${Docs}/api-notes.md`,
            `${Docs}/changelog.md`,
        ]);
        const opened = renderToStaticMarkup(<GiveDialogView {...filled} open preview={visibleMessage(message)} />);
        expect(opened).toContain('aria-expanded="true"');
        expect(opened).toContain(
            `Compare these docs with the code\nFiles:\n${Docs}/api-notes.md\n${Docs}/changelog.md</pre>`
        );
    });
});

describe("the agents", () => {
    const rows = giveAgentRows(
        [
            agent("b1", "Albane", "idle"),
            agent("b2", "Hector", "working"),
            agent("b3", "Ondine", "waiting"),
            agent("b4", "Gaspard", "error"),
            agent("b5", "Hugo", "idle"),
            agent("b6", "Iris", "idle"),
        ],
        {
            files: [],
            limit: 4000,
            agents: [
                { blockid: "b1", status: "ready" },
                { blockid: "b2", status: "working" },
                { blockid: "b3", status: "waiting" },
                { blockid: "b4", status: "error" },
                { blockid: "b5", status: "notlocal" },
                { blockid: "b6", status: "noadapter" },
            ],
        }
    );

    it("lists each with its first name and its provider, and the state of the one that can receive", () => {
        const markup = html({ rows });
        expect(markup).toContain(">Albane<");
        expect(markup).toContain(">Claude Code<");
        expect(markup).toContain("waiting for input");
    });

    it("lists the ones that cannot receive with their reason, and does not let them be chosen", () => {
        const markup = html({ rows });
        const radio = (blockId: string) => markup.match(new RegExp(`<input[^>]*value="${blockId}"[^>]*>`))[0];
        expect(radio("b1")).not.toContain("disabled");
        for (const blockId of ["b2", "b3", "b4", "b5", "b6"]) {
            expect(radio(blockId)).toContain("disabled");
        }
        expect(markup).toContain("Hector is working");
        expect(markup).toContain("Ondine is waiting for your answer");
        expect(markup).toContain("Gaspard stopped on an error");
        expect(markup).toContain("It can receive once it waits for input.");
        expect(markup).toContain("It can receive once it is back at its prompt.");
        expect(markup).toContain("Its terminal is on another computer: MoltenTerm cannot type into it.");
        expect(markup).toContain("MoltenTerm cannot type into Claude Code yet.");
    });

    it("says so when no agent runs in the view, and offers nothing to choose", () => {
        const markup = html({ rows: [] });
        expect(markup).toContain('data-testid="give-no-agent"');
        expect(markup).toContain("No agent runs in this view");
        expect(markup).toContain("Start an agent in a panel of this view, then give it the files.");
        expect(markup).not.toContain('role="radio"');
        expect(markup).not.toMatch(/<input[^>]*type="radio"/);
        expect(sendButton(markup)).toContain("disabled");
    });

    it("offers only the agents of the panel's own tab", () => {
        const store = createStore();
        const tabs: Record<string, Tab> = {
            here: { oid: "here", blockids: ["panel-1", "b1", "b2"] } as Tab,
            elsewhere: { oid: "elsewhere", blockids: ["b9"] } as Tab,
        };
        const data = atom<AgentStatesData>({
            states: { b1: agent("b1", "Albane"), b2: agent("b2", "Hector"), b9: agent("b9", "Zoe") },
            versions: {},
        });
        const here = tabAgentsAtom(atom(tabs.here), data);
        const elsewhere = tabAgentsAtom(atom(tabs.elsewhere), data);
        expect(store.get(here).map((a) => a.firstname)).toEqual(["Albane", "Hector"]);
        expect(store.get(elsewhere).map((a) => a.firstname)).toEqual(["Zoe"]);
        expect(store.get(tabAgentsAtom(atom(null as Tab), data))).toEqual([]);
    });
});

describe("the files", () => {
    it("shows a file that is left out struck through, with why, and its name as it can be read", () => {
        const left = [
            ...files("api-notes.md"),
            { path: `${Docs}/notes\u001b[2K.md`, status: "control" as GiveFileStatus },
            { path: `${Docs}/draft.md `, status: "space" as GiveFileStatus },
        ];
        const markup = html({ files: left });
        expect(markup).toContain("notes\u241b[2K.md");
        expect(markup).not.toContain("\u001b");
        expect(markup).toContain("Not sent: its name holds control characters");
        expect(markup).toContain("Not sent: its name ends with a space");
        expect(markup).not.toContain("starts or ends");
        expect(markup.match(/data-status="control"/g)).toHaveLength(1);
        expect(markup).toMatch(/line-through[^>]*><span[^>]*>notes\u241b\[2K\.md</);
    });

    it("says why a name that draws nothing, mentions a file or ends with a backslash is not sent", () => {
        const left = [
            { path: `${Docs}/ta\u{e0067}g.md`, status: "hidden" as GiveFileStatus },
            { path: `${Docs}/my @notes.md`, status: "mention" as GiveFileStatus },
            { path: `${Docs}/a\\`, status: "backslash" as GiveFileStatus },
        ];
        const markup = html({ files: left });
        expect(markup).toContain("Not sent: its name holds characters that cannot be seen");
        expect(markup).toContain(
            "Not sent: its name has a space followed by @, which an agent may read as another file"
        );
        expect(markup).toContain(
            "Not sent: its name ends with a backslash, which an agent may read as a line that goes on"
        );
        expect(markup).toContain("ta\u27e8U+E0067\u27e9g.md");
        expect(markup).not.toContain("\u{e0067}");
        expect(markup.match(/line-through/g)).toHaveLength(3);
    });

    it("shows a name with a direction mark as its code point, so it cannot pass for another", () => {
        const markup = html({ files: [{ path: `${Docs}/invoice\u202efdp.exe`, status: "ok" }] });
        expect(markup).toContain("invoice\u27e8U+202E\u27e9fdp.exe");
        expect(markup).not.toContain("\u202e");
    });

    it("shows every other character that draws nothing as its code point, in the name and in the tip", () => {
        const path = `${Docs}/co\u00adop\u200d\ufe0f.md`;
        const markup = html({ files: [{ path, status: "ok" }] });
        expect(markup).toContain("co\u27e8U+00AD\u27e9op\u27e8U+200D\u27e9\u27e8U+FE0F\u27e9.md");
        for (const hidden of ["\u00ad", "\u200d", "\ufe0f"]) {
            expect(markup).not.toContain(hidden);
        }
        expect(markup).toContain(`data-tip="${Docs}/co\u27e8U+00AD\u27e9op\u27e8U+200D\u27e9\u27e8U+FE0F\u27e9.md"`);
    });

    it("draws an ordinary emoji name as it is, and still tells what is not part of an emoji", () => {
        const family = "\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67";
        const markup = html({
            files: [
                { path: `${Docs}/${family} photos.png`, status: "ok" },
                { path: `${Docs}/\u2764\ufe0f notes.md`, status: "ok" },
                { path: `${Docs}/rep\u200dort.md`, status: "ok" },
            ],
        });
        expect(markup).toContain(`>${family} photos.png<`);
        expect(markup).toContain(">\u2764\ufe0f notes.md<");
        expect(markup).toContain(">rep\u27e8U+200D\u27e9ort.md<");
        expect(markup).toContain(`data-tip="${Docs}/${family} photos.png"`);
    });

    it("keeps the end of a long name as well as its start: the start is what a short line cuts", () => {
        const name = `${"quarterly-report-".repeat(3)}final-draft.docx`;
        const markup = html({ files: [{ path: `${Docs}/${name}`, status: "ok" }] });
        const head = markup.match(/data-testid="give-file-head"[^>]*>([^<]*)</)[1];
        const tail = markup.match(/data-testid="give-file-tail"[^>]*>([^<]*)</)[1];
        expect(head + tail).toBe(name);
        expect(tail).toBe("l-draft.docx".slice(-12));
        expect(markup).toMatch(/class="overflow-hidden text-ellipsis whitespace-pre"[^>]*data-testid="give-file-head"/);
        expect(markup).toMatch(/class="shrink-0 whitespace-pre"[^>]*data-testid="give-file-tail"/);
    });

    // Two spaces in a name are two characters of it: collapsed, "a  b.md" would read as the name "a b.md" of another file.
    it("draws the spaces of a name as they are, at its start as at its end", () => {
        const markup = html({ files: [{ path: `${Docs}/a  b.md`, status: "ok" }] });
        const head = markup.match(/<span[^>]*data-testid="give-file-head"[^>]*>/)[0];
        expect(head).toMatch(/whitespace-pre/);
        expect(head).not.toMatch(/whitespace-nowrap|truncate/);
        expect(markup).toContain(">a  b.md<");
    });

    it("draws a short name in one piece", () => {
        const markup = html({ files: files("api-notes.md") });
        expect(markup).toContain('data-testid="give-file-head"');
        expect(markup).not.toContain('data-testid="give-file-tail"');
    });

    it("keeps the files of another computer under their own folder, never the home of this one", () => {
        const markup = html({ files: [{ path: "/home/sam/srv/a.md", status: "ok" }], remote: true });
        expect(markup).toContain("/home/sam/srv");
        expect(markup).not.toContain("~/srv");
    });

    it("says so when none can be named, and keeps Send off", () => {
        const none = [{ path: `${Docs}/a\u001bb.md`, status: "control" as GiveFileStatus }];
        const markup = html({ files: none, count: 1, blocked: "nofiles", instruction: "x", chosenId: "b1" });
        expect(markup).toContain("None of these files can be named to an agent.");
        expect(sendButton(markup)).toContain("disabled");
    });
});

describe("the files outside the bound", () => {
    const outside = (level: "project" | "workspace" | "context", count: number) =>
        html({ outside: count, scope: { root: "/home/sam/atlas", name: "atlas", level } });

    it("names them before Send, with the bound's own words and that the agent gets paths only", () => {
        expect(outside("project", 2)).toContain(
            "2 files are outside the project atlas. The agent gets their paths only: MoltenTerm opens no new access."
        );
        expect(outside("project", 1)).toContain(
            "1 file is outside the project atlas. The agent gets its path only: MoltenTerm opens no new access."
        );
        expect(outside("workspace", 2)).toContain("2 files are outside atlas, the folder of this workspace.");
        expect(outside("context", 1)).toContain("1 file is outside atlas, the folder of this context.");
    });

    it("says nothing when every file is inside, or the panel has no bound", () => {
        expect(html({ outside: 0, scope: { root: "/home/sam/atlas", name: "atlas", level: "project" } })).not.toContain(
            "give-outside"
        );
        expect(html({ outside: 2, scope: null })).not.toContain("give-outside");
    });
});

describe("what stops Send", () => {
    it("tells how long the message would be, and the most it may be", () => {
        const markup = html({ blocked: "toolong", length: 4123, limit: 4000, instruction: "x", chosenId: "b1" });
        expect(markup).toContain("The message would be 4123 characters, over the 4000 an agent can be given at once.");
        expect(sendButton(markup)).toContain("disabled");
    });

    it("says when wavesrv could not check", () => {
        expect(html({ checkFailed: true })).toContain("MoltenTerm could not check the files and the agents.");
    });

    it("says why nothing was typed, in wavesrv's own sentence, and leaves Send on to try again", () => {
        const markup = html({
            refusal: { text: "Hector is working: wait for its turn to end." },
            instruction: "x",
            chosenId: "b1",
            blocked: null,
        });
        expect(markup).toContain('data-testid="give-refused"');
        expect(markup).toContain("Hector is working: wait for its turn to end.");
        expect(sendButton(markup)).not.toContain("disabled");
    });
});

describe("typed, not sent", () => {
    const typed = view({
        instruction: "Compare these",
        chosenId: "b1",
        blocked: null,
        typed: {
            text: "Typed in Albane's prompt without Enter: you may have an unsent message there.",
            name: "Albane",
        },
    });

    it("says so with wavesrv's sentence, locks the field and offers Close, never a second Send", () => {
        const markup = renderToStaticMarkup(<GiveDialogView {...typed} />);
        expect(markup).toContain('data-testid="give-typed"');
        expect(markup).toContain("Typed in Albane&#x27;s prompt without Enter");
        expect(markup).toMatch(/<textarea[^>]*readOnly=""|<textarea[^>]*readonly=""/);
        expect(markup).toContain('data-testid="give-done"');
        expect(markup).not.toContain('data-testid="give-send"');
        expect(markup).not.toContain('data-testid="give-cancel"');
    });

    it("gives the answer the focus the Send button had: a held Enter would otherwise close it unread", () => {
        const markup = renderToStaticMarkup(<GiveDialogView {...typed} />);
        const notice = markup.match(/<div[^>]*data-testid="give-notice"[^>]*>/)[0];
        expect(notice).toContain('tabindex="-1"');
        expect(markup.indexOf("give-notice")).toBeLessThan(markup.indexOf("give-typed"));
    });

    it("lets a repeated Enter pass the Close button by: only a new press answers", () => {
        const repeated = { repeat: true, preventDefault: vi.fn() };
        ignoreRepeat(repeated);
        expect(repeated.preventDefault).toHaveBeenCalledTimes(1);
        const fresh = { repeat: false, preventDefault: vi.fn() };
        ignoreRepeat(fresh);
        expect(fresh.preventDefault).not.toHaveBeenCalled();
    });

    it("says that it went out when the bar that would say so is gone, and offers Close alone", () => {
        const markup = html({
            instruction: "Compare these",
            chosenId: "b1",
            blocked: null,
            sent: { text: "Given to Albane", name: "Albane" },
        });
        expect(markup).toContain('data-testid="give-sent"');
        expect(markup).toContain("Given to Albane");
        expect(markup).toMatch(/<textarea[^>]*readonly=""/i);
        expect(markup).toContain('data-testid="give-done"');
        expect(markup).not.toContain('data-testid="give-send"');
        expect(markup).not.toContain('data-testid="give-cancel"');
    });
});

describe("while it types", () => {
    const sending = () => html({ sending: true, instruction: "Compare these", chosenId: "b1", blocked: null });

    it("keeps Send off and the field fixed, so nothing is sent twice", () => {
        const markup = sending();
        expect(sendButton(markup)).toContain("disabled");
        expect(markup).toMatch(/<textarea[^>]*readonly=""/i);
    });

    it("turns Cancel and the cross off, as Escape is: the answer would have nowhere to go", () => {
        const markup = sending();
        expect(markup.match(/<button[^>]*data-testid="give-cancel"[^>]*>/)[0]).toContain("disabled");
        expect(markup.match(/<button[^>]*data-testid="give-close"[^>]*>/)[0]).toContain("disabled");
    });

    it("leaves Cancel and the cross on while nothing is typed", () => {
        const markup = html({ instruction: "Compare these", chosenId: "b1", blocked: null });
        expect(markup.match(/<button[^>]*data-testid="give-cancel"[^>]*>/)[0]).not.toContain("disabled");
        expect(markup.match(/<button[^>]*data-testid="give-close"[^>]*>/)[0]).not.toContain("disabled");
    });
});

describe("the French dialog", () => {
    it("is in French from the title to the hint, with the same structure", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const markup = html({ instruction: "Compare ces docs", chosenId: "b1", blocked: null });
        expect(markup).toContain("Confier 3 éléments à un agent");
        expect(markup).toContain("Que doit faire l&#x27;agent avec ces fichiers\u00a0?");
        expect(markup).toContain("en attente d&#x27;une saisie");
        expect(markup).toContain(
            "Tapé dans l&#x27;invite de l&#x27;agent Albane, et envoyé une fois si elle est libre. Sinon il y reste tapé, et vous en êtes informé."
        );
        expect(markup).toContain("Envoyer");
        expect(markup).not.toContain("What should the agent");
    });
});
