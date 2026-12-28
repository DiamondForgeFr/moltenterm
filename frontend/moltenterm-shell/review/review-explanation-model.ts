// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Validate window's Explanation step, the pure part (FR-REV-038 AC2 and AC4, FR-REV-039): what the step says for each
// shape of ticket, and where its words come from. The agent's explanation (PrExplanation) is used when it is written;
// until then the ticket's own text stands in, and a PR with no ticket speaks for itself. The size, the files and the
// tickets are GitHub's (ExplainFacts), never the agent's. Every string is text, shown as text.

import { isEpicType } from "../reviews/reviews-ticket-families";
import type { ExplainFacts, ExplainFile, ExplainParent, ExplainTicket } from "./review-explain-facts";
import type { PrExplanation } from "./review-explanation";
import type { Translate } from "./review-stepper";
import { plural } from "./review-stepper";

export type ExplainKind = "fix" | "feature" | "task" | "subtask" | "ticket" | "change";

// What the Integration panel read of the PR's ticket, used while the fresh read is not there or failed.
export type ExplainPanelTicket = {
    number: number;
    title?: string;
    url?: string;
    closes?: boolean;
    type?: string;
    parent?: ExplainParent;
};

export type ExplainInput = {
    prNumber: number;
    prTitle: string;
    headref?: string;
    facts: ExplainFacts | null;
    explanation: PrExplanation | null;
    // The first name of the agent that signed the PR, "" for none.
    agent?: string;
    panel?: ExplainPanelTicket;
    // The head commit the window shows: a text written for another one says so.
    headoid?: string;
    // The window can ask for an explanation: the seam of the explanation client is plugged in.
    canAsk: boolean;
    // The explanations write themselves, as the setting and the developer's off mark say (explain-switch.ts): the tips
    // tell where to turn that off only then.
    explainOn: boolean;
    // The interface language's name, for "Explain in {language}".
    language: string;
};

export type ExplainTicketLine = { number: number; label: string; text: string; url?: string };

// "Part 2 of 3 of Ticket #410 Export" or "Delivers a part of Ticket #410 Export": lead, then the ticket as a link.
export type ExplainPartLine = { lead: string; label: string; title: string; url?: string };

export type ExplainNoteCode = "none" | "writing" | "failed" | "noagent" | "stale" | "prtext";

// ask is the button's words; tip says what a click sends, to the project's coding agent, for the button's data-tip; about is
// the note's own data-tip, the commit a former text was written for.
export type ExplainNote = { code: ExplainNoteCode; text: string; ask: string; tip: string; about?: string };

export type ExplainTechRow = { id: string; label: string; text: string };

export type ExplanationView = {
    kind: ExplainKind;
    kindLabel: string;
    // "Ticket #414", "2 tickets" or "No ticket".
    ref: string;
    agentText: string;
    part?: ExplainPartLine;
    // What the merge leaves to the ticket when it does not close it, or that the PR has none; "" when it closes it.
    fate: string;
    title: string;
    goal: string;
    done: string;
    // One quiet line, always with a written text: it is the coding agent's word, never MoltenTerm's. "" with none.
    byline: string;
    // The byline's tip (FR-REV-039 AC-5): what was sent to the agent, and where to turn the writing by itself off. "" with
    // no byline.
    bylineTip: string;
    tickets: ExplainTicketLine[];
    note?: ExplainNote;
    tech: ExplainTechRow[];
    // The size and the main files, from GitHub; absent while the facts are not read.
    size?: { files: number; additions: number; deletions: number; text: string };
    files: ExplainFile[];
    more: number;
    moreText: string;
    // The facts are being read: the step shows what it has and says nothing of the size yet.
    reading: boolean;
};

const GoalCap = 260;
const TechOrder = ["cause", "fix", "approach", "changes", "tests", "left"] as const;

export type TechRowId = (typeof TechOrder)[number];

// A ticket type's name, as the project writes it ("sf-story", "Bug", "Feature"), as a kind. Anything the project names its
// own way is "": the step then says Ticket. An Epic is a grouper and a story is what its Stories read as.
export function kindOfType(type: string | undefined): "fix" | "feature" | "task" | "" {
    const name = (type ?? "")
        .toLowerCase()
        .replace(/^sf[-_ ]/, "")
        .trim();
    if (name === "") {
        return "";
    }
    if (/(^|[^a-z])(issue|bug|fix|defect|hotfix|bugfix)([^a-z]|$)/.test(name)) {
        return "fix";
    }
    if (/(story|feature|epic|enhancement|improvement)/.test(name)) {
        return "feature";
    }
    if (/(task|chore)/.test(name)) {
        return "task";
    }
    return "";
}

export function kindOfBranch(branch: string | undefined): "fix" | "feature" | "" {
    const head = (branch ?? "").split("/")[0].toLowerCase();
    if (["fix", "bugfix", "hotfix"].includes(head)) {
        return "fix";
    }
    if (["feature", "feat"].includes(head)) {
        return "feature";
    }
    return "";
}

// The first paragraph of a ticket that says something: no heading, no fence, no comment, the markup dropped, cut on a word.
export function plainGoal(text: string | undefined, cap = GoalCap): string {
    const lines = (text ?? "").replace(/\r/g, "").split("\n");
    let fenced = false;
    let inComment = false;
    const paragraph: string[] = [];
    for (const raw of lines) {
        const line = raw.trim();
        if (line.startsWith("```") || line.startsWith("~~~")) {
            fenced = !fenced;
            continue;
        }
        if (fenced) {
            continue;
        }
        if (inComment || line.startsWith("<!--")) {
            inComment = !line.includes("-->");
            continue;
        }
        if (line === "") {
            if (paragraph.length > 0) {
                break;
            }
            continue;
        }
        if (/^(#{1,6}\s|[-*_]{3,}$|\|)/.test(line)) {
            if (paragraph.length > 0) {
                break;
            }
            continue;
        }
        paragraph.push(line.replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, ""));
    }
    const plain = paragraph
        .join(" ")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/<[^>]+>/g, "")
        .replace(/[*_`~]+/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (plain.length <= cap) {
        return plain;
    }
    const cut = plain.slice(0, cap);
    const space = cut.lastIndexOf(" ");
    return `${(space > cap / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

export function ticketLabel(t: Translate, number: number): string {
    return t("review.validate.ticketRef", { number });
}

// What the Integration panel's row says of the PR's ticket and of who worked on it: the shape of a row of the panel, so
// the Validate window opened from it has the ticket's words before its own read of GitHub answers. A PR with no ticket
// has none, and a closing keyword the panel did not read leaves the doubt (closes absent).
export type PanelRow = {
    ticket?: number;
    tickettitle?: string;
    ticketurl?: string;
    ticketcloses?: "yes" | "no";
    agents?: { firstname?: string }[];
};

export function panelOf(row: PanelRow | undefined): { ticket?: ExplainPanelTicket; agent: string } {
    const agent = row?.agents?.find((a) => !!a.firstname)?.firstname ?? "";
    if (!row?.ticket || row.ticket <= 0) {
        return { agent };
    }
    return {
        agent,
        ticket: {
            number: row.ticket,
            title: row.tickettitle || undefined,
            url: row.ticketurl || undefined,
            closes: row.ticketcloses == null ? undefined : row.ticketcloses === "yes",
        },
    };
}

// What the PR's tickets are: the fresh read when it answered, else what the Integration panel read.
export function ticketsOf(facts: ExplainFacts | null, panel: ExplainPanelTicket | undefined): ExplainTicket[] {
    if (facts?.ticketsread && facts.tickets.length > 0) {
        return facts.tickets;
    }
    if (panel && panel.number > 0) {
        return [
            {
                number: panel.number,
                title: panel.title,
                url: panel.url,
                state: "open",
                type: panel.type,
                closes: panel.closes,
                parent: panel.parent,
            },
        ];
    }
    return [];
}

// The ticket the PR is for: the one the read says, else the first.
export function primaryTicket(
    tickets: readonly ExplainTicket[],
    facts: ExplainFacts | null,
    panel: ExplainPanelTicket | undefined
): ExplainTicket | undefined {
    const wanted = facts?.ticket || panel?.number || 0;
    return tickets.find((tk) => tk.number === wanted) ?? tickets[0];
}

// Whether the PR closes the ticket when it merges. Unknown reads as yes: the part line says what is known, never a guess.
export function closesTicket(
    ticket: ExplainTicket,
    facts: ExplainFacts | null,
    panel: ExplainPanelTicket | undefined
): boolean {
    if (facts) {
        return facts.closing.includes(ticket.number);
    }
    if (ticket.closes != null) {
        return ticket.closes;
    }
    return panel?.closes ?? true;
}

// The tickets the PR closes: more than one makes the "several tickets" shape.
export function closedTickets(tickets: readonly ExplainTicket[], facts: ExplainFacts | null): ExplainTicket[] {
    return tickets.filter((tk) => (facts ? facts.closing.includes(tk.number) : tk.closes === true));
}

// The place of a ticket among the parts of the ticket it belongs to; an Epic is not such a ticket.
export function partOf(ticket: ExplainTicket): { parent: ExplainParent; n?: number; m: number } | undefined {
    const parent = ticket.parent;
    if (!parent || isEpicType(parent.type) || parent.parts.length === 0) {
        return undefined;
    }
    const index = parent.parts.findIndex((p) => p.number === ticket.number);
    const m = Math.max(parent.total ?? 0, parent.parts.length);
    return { parent, n: index < 0 ? undefined : index + 1, m };
}

export function kindOfTicket(ticket: ExplainTicket | undefined, headref: string | undefined): ExplainKind {
    if (!ticket) {
        return kindOfBranch(headref) || "change";
    }
    const kind = kindOfType(ticket.type);
    if (kind === "task") {
        return partOf(ticket) ? "subtask" : "task";
    }
    if (kind !== "") {
        return kind;
    }
    return partOf(ticket) ? "subtask" : "ticket";
}

function partLine(
    t: Translate,
    ticket: ExplainTicket,
    closes: boolean,
    place: ReturnType<typeof partOf>
): ExplainPartLine | undefined {
    if (place) {
        const label = ticketLabel(t, place.parent.number);
        const lead =
            place.n != null
                ? t("review.validate.part.of", { n: place.n, m: place.m })
                : t("review.validate.part.ofSome");
        return { lead, label, title: place.parent.title ?? "", url: place.parent.url };
    }
    if (!closes) {
        return {
            lead: t("review.validate.part.delivers"),
            label: ticketLabel(t, ticket.number),
            title: ticket.title ?? "",
            url: ticket.url,
        };
    }
    return undefined;
}

// Said only once GitHub's facts or the panel's row tell it: an unread ticket is never told as absent.
function fateOf(t: Translate, input: ExplainInput, primary: ExplainTicket | undefined): string {
    const { facts, panel } = input;
    if (primary) {
        return closesTicket(primary, facts, panel) || primary.state === "closed"
            ? ""
            : t("review.validate.fate.open", { number: primary.number });
    }
    return facts != null && !facts.ticket && facts.closing.length === 0 ? t("review.validate.fate.none") : "";
}

// What is sent, and where to turn the writing by itself off: the second sentence only while it is on, since "turn this off"
// is no use to a developer who did (FR-REV-039 AC-5).
function withTurnOff(t: Translate, sends: string, turnOff: string, input: ExplainInput): string {
    return input.explainOn ? `${t(sends)} ${t(turnOff)}` : t(sends);
}

function noteOf(t: Translate, input: ExplainInput, hasTicket: boolean): ExplainNote | undefined {
    const e = input.explanation;
    const ask = (key: string) => (input.canAsk ? t(key, { language: input.language }) : "");
    const tip = input.canAsk
        ? withTurnOff(t, "review.validate.note.sends", "review.validate.note.sendsOff", input)
        : "";
    if (e?.state === "ready") {
        // A text written for another commit than the one shown is a former one, whatever else is known of it. The commit it
        // was written for is in the note's tip.
        const other = e.head && input.headoid && e.head !== input.headoid;
        if (!e.stale && !other) {
            return undefined;
        }
        const about = e.head ? t("review.validate.note.writtenFor", { head: e.head.slice(0, 7) }) : "";
        return {
            code: "stale",
            text: t("review.validate.note.stale"),
            ask: ask("review.validate.note.askAgain"),
            tip,
            about,
        };
    }
    switch (e?.state) {
        case "writing":
            return { code: "writing", text: t("review.validate.note.writing"), ask: "", tip: "" };
        case "failed": {
            const why = e.reason && e.reason !== "cap" ? t(`review.validate.note.why.${e.reason}`) : "";
            // The click tries again whatever the failure was: a missing sign-in, a diff too large, a stopped agent.
            return {
                code: "failed",
                text: why ? t("review.validate.note.failedWhy", { why }) : t("review.validate.note.failed"),
                ask: ask("review.validate.note.retry"),
                tip,
            };
        }
        case "noagent":
            return { code: "noagent", text: t("review.validate.note.noagent"), ask: "", tip: "" };
    }
    if (!hasTicket) {
        return {
            code: "prtext",
            text: t("review.validate.note.prtext"),
            ask: ask("review.validate.note.explain"),
            tip,
        };
    }
    if (e?.state === "none" && e.reason === "cap") {
        return { code: "none", text: t("review.validate.note.capped"), ask: ask("review.validate.note.explain"), tip };
    }
    return { code: "none", text: t("review.validate.note.none"), ask: ask("review.validate.note.explain"), tip };
}

function techRows(t: Translate, explanation: PrExplanation | null): ExplainTechRow[] {
    const tech = explanation?.state === "ready" ? explanation.tech : undefined;
    if (!tech) {
        return [];
    }
    const rows: ExplainTechRow[] = [];
    for (const id of TechOrder) {
        const text = (tech[id] ?? "").trim();
        if (text !== "") {
            rows.push({ id, label: t(`review.validate.tech.${id}`), text });
        }
    }
    return rows;
}

export function buildExplanation(t: Translate, input: ExplainInput): ExplanationView {
    const { facts, explanation } = input;
    const tickets = ticketsOf(facts, input.panel);
    const primary = primaryTicket(tickets, facts, input.panel);
    const closed = closedTickets(tickets, facts);
    const many = closed.length >= 2;
    const kind = kindOfTicket(many ? closed[0] : primary, input.headref);
    const written = explanation?.state === "ready" ? explanation : null;

    let ref = t("review.validate.noTicket");
    if (many) {
        ref = plural(t, "review.validate.ticketCount", closed.length);
    } else if (primary) {
        ref = ticketLabel(t, primary.number);
    }

    let part: ExplainPartLine | undefined;
    if (!many && primary) {
        part = partLine(t, primary, closesTicket(primary, facts, input.panel), partOf(primary));
    }

    const oneTicket = !many && primary ? primary : undefined;
    const fallbackTitle = oneTicket?.title?.trim() || input.prTitle;
    const fallbackGoal = many ? "" : plainGoal(oneTicket ? oneTicket.body : facts?.body);

    const view: ExplanationView = {
        kind,
        kindLabel: t(`review.validate.kind.${kind}`),
        ref,
        agentText: input.agent ? t("review.validate.byAgent", { agent: input.agent }) : "",
        part,
        fate: many ? "" : fateOf(t, input, primary),
        title: written?.title?.trim() || fallbackTitle,
        goal: written?.goal?.trim() || fallbackGoal,
        done: written?.done?.trim() ?? "",
        byline: written != null ? t("review.validate.byline") : "",
        bylineTip:
            written != null ? withTurnOff(t, "review.validate.bylineTip", "review.validate.bylineTipOff", input) : "",
        tickets: many
            ? closed.map((tk) => ({
                  number: tk.number,
                  label: ticketLabel(t, tk.number),
                  text: tk.title ?? "",
                  url: tk.url,
              }))
            : [],
        note: noteOf(t, input, primary != null || many),
        tech: techRows(t, explanation),
        files: facts?.top ?? [],
        more: 0,
        moreText: "",
        reading: facts == null,
    };
    if (facts) {
        view.size = {
            files: facts.files,
            additions: facts.additions,
            deletions: facts.deletions,
            text: plural(t, "review.validate.size", facts.files),
        };
        view.more = Math.max(0, facts.files - facts.top.length);
        view.moreText = view.more > 0 ? plural(t, "review.validate.moreFiles", view.more) : "";
    }
    return view;
}
