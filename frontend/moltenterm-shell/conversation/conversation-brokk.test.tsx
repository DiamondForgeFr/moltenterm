// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A request of MoltenTerm's own told by Brokk (FR-BOSS-005, AC12 to AC14, #2149): what he says of every kind, in both
// languages, where the request stands, where it comes from, and above all what is not his: a pasted copy of his line, and what
// another agent asks. Like the view's other tests they draw one frame in a plain Node environment.

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import { I18nModel, t, tCount } from "../i18n/i18n";
import { ConversationEnvContext } from "./conversation-env";
import { makeFoldStore } from "./conversation-folds";
import { ConversationLinks, ConversationLinksContext } from "./conversation-links-env";
import { ConversationState, ConvItem, ConvTurn, emptyConversation, NoEarlier } from "./conversation-model";
import { DetailOf } from "./conversation-request-detail";
import { TurnView } from "./conversation-turn";
import { brokkSays, JustSentMs, originText, standingWords } from "./request-brokk";
import { RequestsProvider } from "./request-context";
import { ConvRequest, RequestKind, RequestKinds } from "./request-model";

async function speak(language: string) {
    I18nModel.getInstance().setLanguageSetting(language);
    await I18nModel.getInstance().whenReady();
}

afterEach(() => speak("en"));

const Line =
    "[From Brokk (MoltenTerm), on the developer's click] PR #51 conflicts with main. Brief: /private/moltenterm/b.md";
const EarlierLine = "[From MoltenTerm] PR #51 conflicts with main. Brief: /private/moltenterm/b.md";

const pull: ConvRequest = {
    id: "r1",
    kind: "rebase",
    params: { pr: "51" },
    click: true,
    to: "Jules",
    at: 1000,
    marks: [
        { kind: "pr", label: "#51", title: "The promo code" },
        { kind: "ticket", label: "#48", title: "Promo codes" },
    ],
};

const fromAgent: ConvRequest = {
    id: "r3",
    kind: "agent",
    params: { text: "Tell me when a promo code is refused." },
    from: { name: "Malo", agent: "somecli", agentname: "Some CLI", project: "demo-docs" },
    reply: true,
    to: "Jules",
    at: 1000,
    marks: [{ kind: "file", label: "docs/promo.md", title: "12-30" }],
};

const agentOf = (state: AgentStateInfo["state"], extra: Partial<AgentStateInfo> = {}): AgentStateInfo => ({
    blockid: "b1",
    version: 1,
    state,
    since: 1000,
    ...extra,
});

type Options = {
    brokk?: string;
    request?: ConvRequest;
    text?: string;
    open?: boolean;
    ended?: boolean;
    interrupted?: boolean;
    sessionEnded?: boolean;
    after?: ConvItem[];
    agent?: AgentStateInfo;
    folds?: Record<string, boolean>;
    links?: ConversationLinks;
};

const answer: ConvItem = { key: "o2", rev: 1, kind: "text", text: "The branch is up to date." };

function draw(options: Options = {}): string {
    const message: ConvItem = { key: "o1", rev: 1, kind: "user", text: options.text ?? Line, at: 1000 };
    const turn: ConvTurn = {
        key: "o1",
        rev: 1,
        start: 1000,
        items: [message, ...(options.after ?? [])],
        ended: options.ended,
        interrupted: options.interrupted,
    };
    const state: ConversationState = {
        ...emptyConversation("ready"),
        turns: [turn],
        ended: options.sessionEnded === true,
        requests: options.request == null ? undefined : [{ key: "o1", requests: [options.request] }],
    };
    const view = (
        <ConversationEnvContext.Provider value={{ folds: makeFoldStore(options.folds ?? {}) }}>
            <RequestsProvider
                state={state}
                earlier={NoEarlier}
                agent={options.agent}
                asking={false}
                brokk={"brokk" in options ? options.brokk : "Brokk"}
            >
                <TurnView turn={turn} open={options.open === true} />
            </RequestsProvider>
        </ConversationEnvContext.Provider>
    );
    return renderToStaticMarkup(
        options.links == null ? (
            view
        ) : (
            <ConversationLinksContext.Provider value={options.links}>{view}</ConversationLinksContext.Provider>
        )
    );
}

const textOf = (html: string) =>
    html
        .replace(/<[^>]+>/g, "")
        .replace(/&#x27;/g, "'")
        .replace(/\u00a0/g, " ");
const sentence = (html: string) => textOf(/data-testid="request-sentence"[^>]*>([^]*?)<\/p>/.exec(html)?.[1] ?? "");
const standing = (html: string) => textOf(/data-testid="request-standing"[^>]*>([^]*?)<\/div>/.exec(html)?.[1] ?? "");

const Entry = 'data-testid="conversation-request"';
const Bubble = 'data-testid="conversation-user"';

describe("a request of MoltenTerm's own comes from Brokk (AC12)", () => {
    it("shows his face and his name, says it was on a click, and what he asked in his own words", async () => {
        const html = draw({ request: pull });
        expect(html).toContain('aria-label="Message from Brokk"');
        expect(html).toContain("mt-brokk-small-face");
        expect(html).toContain("<b>Brokk</b>");
        expect(html).toContain("on your click");
        expect(html).not.toContain("<b>MoltenTerm</b>");
        expect(sentence(html)).toBe("I asked Jules to bring PR #51 up to date, for Ticket #48.");
        expect(html).not.toContain("/private/moltenterm");
        await speak("fr");
        const fr = draw({ request: pull });
        expect(fr).toContain("sur votre clic");
        expect(sentence(fr)).toBe("J'ai demandé à Jules de remettre à jour la PR #51, pour le Ticket #48.");
    });

    it("says no click of theirs asked for it, and neither of a line nobody described", () => {
        const alone = draw({ request: { ...pull, click: false } });
        expect(alone).toContain("without a click from you");
        expect(alone).not.toContain("on your click");
        for (const click of [true, false]) {
            const plain = draw({ request: { ...pull, kind: "plain", click } });
            expect(plain).not.toContain("click");
            expect(sentence(plain)).toBe("I sent a request to Jules.");
        }
    });

    it("draws a pull request and a ticket as the app's marks, once", () => {
        const url = "https://github.com/acme/shop";
        const links: ConversationLinks = {
            project: {
                url,
                things: new Map([
                    [51, { kind: "pr", number: 51, url: `${url}/pull/51`, title: "Codes", state: "merged" }],
                ]),
            },
            openThing: () => undefined,
        };
        const html = draw({ request: pull, links });
        expect(html.match(/class="df-link-mark"/g)).toHaveLength(2);
        expect(html).not.toContain("mt-conv-req-marks");
        // The project knows the pull request: its state and its page. The ticket is only what the record says of it.
        expect(html.match(/data-state="merged"/g)).toHaveLength(1);
        expect(html.match(/data-clickable/g)).toHaveLength(1);
        expect(html).toContain('data-tip="Promo codes"');
        expect(draw({ request: pull })).not.toContain("data-clickable");
    });

    it("keeps below the sentence the pictures, the page and the ticket it does not name", () => {
        const review: ConvRequest = { ...pull, kind: "worktree" };
        const html = draw({ request: review });
        expect(sentence(html)).toBe("I asked Jules to clean up the work folder of PR #51.");
        const marks = html.slice(html.indexOf("mt-conv-req-marks"));
        expect(marks).toContain("Ticket #48");
        expect(marks).not.toContain("PR #51");
    });
});

/** What a request of each kind records (pkg/molten). */
const Params: Partial<Record<RequestKind, Record<string, string>>> = {
    pagecomments: { count: "2", page: "Your cart" },
    prresume: { pr: "51" },
    reviewround: { pr: "51", round: "2" },
    rebase: { pr: "51" },
    rebasesecurity: { pr: "51", fix: "49" },
    rebasebatch: { pr: "51", base: "main" },
    checks: { pr: "51" },
    unblock: { pr: "51" },
    subagent: { branch: "fix/51" },
    worktree: { pr: "51" },
    securityfix: { count: "2" },
    securitymore: { count: "1" },
    carry: { pr: "51", target: "rc-1.2.0" },
    release: { version: "1.2.0" },
    ticket: { ticket: "48" },
    job: { job: "tests" },
    trustgiven: { project: "demo-shop" },
    pipeline: { project: "demo-shop" },
    tab: { page: "Your cart" },
    designchoice: { mod: "Night" },
    designskip: { mod: "Night" },
    designagree: { mod: "Night" },
    designvalidate: { mod: "Night" },
    designgiveup: { mod: "Night" },
    briefing: { pr: "51" },
    review: { pr: "51" },
    question: { pr: "51", text: "Why this test?" },
    discuss: { pr: "51", text: "Is it needed?" },
    translate: { pr: "51", count: "2" },
    sentallowed: { to: "Malo" },
    sentrefused: { to: "Malo" },
    sentfailed: { to: "Malo" },
};

const words = { t, tCount };
const wordsOf = (request: ConvRequest) =>
    brokkSays(words, request)
        .map((part) => (typeof part === "string" ? part : `<${part.kind} ${part.number}>`))
        .join("");

describe("his sentences", () => {
    const Variants: [RequestKind, Record<string, string>][] = [
        ...RequestKinds.map((kind): [RequestKind, Record<string, string>] => [kind, Params[kind] ?? {}]),
        ["pagecomments", { count: "1" }],
        ["pagecomments", { count: "2", lead: "yes" }],
        ["pagecomments", { count: "2", lead: "yes", page: "Your cart" }],
        ["rebase", { pr: "51", merged: "49" }],
        ["subagent", {}],
        ["tab", {}],
        ["question", { pr: "51" }],
        ["discuss", { pr: "51" }],
    ];

    it("says every kind in the first person, in both languages, with nothing left to fill", async () => {
        for (const [language, first] of [
            ["en", /^I (?:asked|gave|told|sent|showed) /],
            ["fr", /^J'ai (?:demandé|transmis|dit|montré) /],
        ] as const) {
            await speak(language);
            for (const [kind, params] of Variants) {
                const said = wordsOf({ ...pull, kind, params });
                const where = `${language} ${kind} ${JSON.stringify(params)}: ${said}`;
                expect(said, where).toMatch(first);
                expect(said, where).toContain("Jules");
                expect(said, where).not.toMatch(/[{}!\u2014]|conversation\./);
                expect(said, where).not.toContain("\u0001");
                for (const [name, value] of Object.entries(params)) {
                    const shown = name === "lead" || (name === "count" && value === "1" && kind === "pagecomments");
                    expect(shown || said.includes(value), `${where} (${name})`).toBe(true);
                }
            }
        }
    });

    it("names the agent without a first name too, and says nothing that depends on who it is", async () => {
        await speak("fr");
        const unnamed = { ...pull, to: undefined };
        expect(wordsOf(unnamed)).toBe("J'ai demandé à l'agent de remettre à jour la <pr 51>, pour le <ticket 48>.");
        const stopped = standingWords(words, unnamed, { state: "stopped" }, 0);
        expect(stopped.lead).toBe("L'agent n'a pas fini, le travail s'est arrêté.");
    });

    it("keeps what a record holds as words: a name is never a mark nor a place to fill", () => {
        const odd = { ...pull, kind: "release", params: { version: "\u0001pr\u0001 {name} <b>" } };
        expect(wordsOf(odd)).toBe("I asked Jules to resolve what stops the release pr {name} <b>.");
        expect(draw({ request: odd })).toContain("pr {name} &lt;b&gt;.");
    });

    it("still says a request an earlier version recorded with less", () => {
        expect(wordsOf({ ...pull, params: {}, marks: undefined })).toBe("I sent a request to Jules.");
        expect(wordsOf({ id: "r8", kind: "", at: 0 })).toBe("I sent a request to the agent.");
        const html = draw({ request: { ...pull, marks: undefined }, text: EarlierLine });
        expect(html).toContain(Entry);
        expect(sentence(html)).toBe("I asked Jules to bring PR #51 up to date.");
        expect(html).not.toContain("[From MoltenTerm]");
    });
});

describe("where it stands, on its last line (AC12)", () => {
    it("says it was received until the agent starts", () => {
        const justNow = { ...pull, at: Date.now() };
        expect(standingWords(words, pull, { state: "sent" }, JustSentMs - 1).lead).toBe("Jules just received it.");
        expect(standingWords(words, pull, { state: "sent" }, JustSentMs).lead).toBe("Jules received it.");
        const html = draw({ request: justNow });
        expect(html).toContain('data-state="sent"');
        expect(draw({ request: pull, after: [answer] })).not.toContain('data-testid="request-standing"');
        expect(draw({ request: pull, ended: true })).not.toContain('data-testid="request-standing"');
    });

    it("says the agent is on it, and the turn does not say it a second time", () => {
        const html = draw({ request: pull, open: true, agent: agentOf("working") });
        expect(standing(html)).toContain("Jules is on it,");
        expect(html).not.toContain('data-testid="conversation-working"');
    });

    it("says it is done, with the agent's words in quotes under its name", async () => {
        const done = { ...pull, outcome: { state: "done" as const, text: "The tests pass." } };
        expect(draw({ request: done })).toContain("<b>Done.</b> Jules: “The tests pass.”");
        await speak("fr");
        expect(standing(draw({ request: done }))).toBe("C'est fait. Jules : « The tests pass. »");
        expect(standing(draw({ request: { ...done, outcome: { state: "done", text: "" } } }))).toBe("C'est fait.");
    });

    it("says it needs them, with the agent's words in quotes and MoltenTerm's without", () => {
        const needs = { ...pull, outcome: { state: "needsyou" as const, text: "Keep main or mine?" } };
        expect(standing(draw({ request: needs }))).toBe("Jules needs you. “Keep main or mine?”");
        const said = agentOf("waiting", { message: "Allow npm test?" });
        expect(standing(draw({ request: pull, open: true, agent: said }))).toBe("Jules needs you. “Allow npm test?”");
        const worded = agentOf("waiting", { message: "Waits", messagetext: { code: "no.such.code" } });
        expect(standing(draw({ request: pull, open: true, agent: worded }))).not.toContain("“");
    });

    it("says the work stopped only when something says so", () => {
        expect(standing(draw({ request: pull, ended: true, interrupted: true }))).toBe(
            "Jules did not finish, the work stopped."
        );
        expect(standing(draw({ request: pull, sessionEnded: true }))).toBe("Jules did not finish, the work stopped.");
        // A transcript that did not close its last turn: the agent answered, which may well be the end.
        expect(standing(draw({ request: pull, sessionEnded: true, after: [answer] }))).toBe("");
        const done = { ...pull, outcome: { state: "done" as const, text: "" } };
        expect(standing(draw({ request: done, ended: true, interrupted: true }))).toBe("Done.");
    });

    it("says what became of a message to another agent, and leaves the work to the turn", () => {
        const told = (kind: string) => ({ ...pull, kind, params: { to: "Malo" }, marks: undefined });
        expect(standing(draw({ request: told("sentrefused") }))).toBe("It is not sent.");
        expect(standing(draw({ request: told("sentfailed") }))).toBe("It is not sent.");
        expect(standing(draw({ request: told("sentallowed") }))).toBe("It is sent.");
        const open = draw({ request: told("sentrefused"), open: true, agent: agentOf("working") });
        expect(standing(open)).toBe("It is not sent.");
        expect(open).toContain('data-testid="conversation-working"');
    });
});

describe("what is not his (AC13)", () => {
    it("leaves a pasted copy of his line the developer's message", () => {
        for (const text of [Line, EarlierLine]) {
            const html = draw({ text });
            expect(html).toContain(Bubble);
            expect(html).not.toContain(Entry);
            expect(html).not.toContain("mt-brokk-small-face");
        }
    });

    it("changes nothing of what another agent asks", () => {
        const folds = { "request:r3": true };
        expect(draw({ request: fromAgent })).toBe(draw({ request: fromAgent, brokk: "" }));
        expect(draw({ request: fromAgent, folds })).toBe(draw({ request: fromAgent, folds, brokk: "" }));
        expect(draw({ request: fromAgent })).toContain("<b>Malo</b>");
        expect(draw({ request: fromAgent })).not.toContain("mt-brokk-small-face");
    });
});

describe("renamed or hidden (AC14)", () => {
    it("carries the name the developer gave him", () => {
        const html = draw({ request: pull, brokk: "Vulcain" });
        expect(html).toContain("<b>Vulcain</b>");
        expect(html).toContain('aria-label="Message from Vulcain"');
        expect(html).not.toContain("Brokk<");
    });

    it("leaves the request to MoltenTerm, as before, while he is hidden", () => {
        for (const brokk of ["", undefined]) {
            const html = draw({ request: pull, brokk });
            expect(html).toContain("<b>MoltenTerm</b>");
            expect(html).toContain("at your request");
            expect(html).toContain("Bring the branch of pull request #51 up to date.");
            expect(html).not.toContain("Brokk");
            expect(html).not.toContain("mt-brokk-small-face");
        }
    });
});

describe("where it comes from, under Details", () => {
    const today = { moment: "10:12", clock: "10:12" };
    const earlier = { moment: "3 Jan 10:12", clock: "10:12" };

    it("says who wrote it, when, and that nobody else did", async () => {
        expect(originText(words, pull, today)).toBe(
            "MoltenTerm wrote it when you clicked, at 10:12. No agent, no page and no AI wrote it."
        );
        expect(originText(words, { ...pull, click: false }, earlier)).toBe(
            "MoltenTerm wrote it without a click from you, on 3 Jan 10:12. No agent, no page and no AI wrote it."
        );
        await speak("fr");
        expect(originText(words, pull, today)).toBe(
            "MoltenTerm l'a écrite quand vous avez cliqué, à 10:12. Aucun agent, aucune page et aucune IA ne l'a écrite."
        );
    });

    it("does not say so of the words of somebody else", () => {
        const of = (kind: RequestKind) => originText(words, { ...pull, kind }, today);
        expect(of("question")).toContain("The words in quotes are yours.");
        expect(of("pagecomments")).toContain("The comments are yours.");
        for (const kind of ["ticket", "brainstorm"] as const) {
            expect(of(kind), kind).not.toContain("No agent");
        }
        expect(of("plain")).toBe("MoltenTerm sent it at 10:12.");
    });

    const detail = (brokk: string, request: ConvRequest, read: Parameters<typeof DetailOf>[0]["read"]) =>
        renderToStaticMarkup(
            <ConversationEnvContext.Provider value={{ folds: makeFoldStore({ "request:r1:raw": true }) }}>
                <RequestsProvider
                    state={emptyConversation("ready")}
                    earlier={NoEarlier}
                    agent={null}
                    asking={false}
                    brokk={brokk}
                >
                    <DetailOf request={request} message={Line} read={read} />
                </RequestsProvider>
            </ConversationEnvContext.Provider>
        );

    it("stands first, then how things were, what is asked, and the raw text", () => {
        const html = detail("Brokk", pull, {
            state: "ready",
            whole: { left: [{ kind: "conflicts", name: "main" }], line: Line, brief: "# Brief" },
        });
        const places = [
            "Where this request comes from",
            "When it was asked",
            "What is asked",
            "Raw text",
            "[From Brokk",
        ];
        const found = places.map((text) => html.indexOf(text));
        expect(found[0]).toBeGreaterThanOrEqual(0);
        expect(found).toEqual([...found].sort((a, b) => a - b));
        expect(html).toContain("The branch conflicts with main.");
    });

    it("still says it once the whole request is no longer kept, and nowhere while he is hidden", () => {
        expect(detail("Brokk", { ...pull, gone: true }, { state: "gone" })).toContain('data-testid="request-origin"');
        const hidden = detail("", pull, { state: "ready", whole: { left: [{ kind: "draft" }] } });
        expect(hidden).not.toContain('data-testid="request-origin"');
        expect(hidden).toContain("What is left");
    });
});
