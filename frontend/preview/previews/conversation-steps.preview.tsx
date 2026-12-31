// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The three states of a turn's list of steps (#3184) on invented data, in the cases of its validated mockup: a finished turn of
// 30 steps, a turn at work whose next step comes with the button over its frame, a plan of ten steps, and six steps, which show
// whole. "asked" holds a question and its answer among the steps before, "long" a turn before the one at work, to read back in.
// ?frame=<name> shows one frame alone, ?state=folded or ?state=all the other two states of the list, ?lang=fr the French,
// ?theme=light the light theme, ?width=N the width (430 for the narrow panel) and ?height=N the height.

import { useState } from "react";
import { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { allFoldOf, listFoldOf } from "../../moltenterm-shell/conversation/conversation-folds";
import type { Folds, ScrollMemory } from "../../moltenterm-shell/conversation/conversation-kept";
import {
    ConversationState,
    ConvItem,
    ConvToolCall,
    ConvTurn,
    emptyConversation,
} from "../../moltenterm-shell/conversation/conversation-model";
import { planTurn } from "../../moltenterm-shell/conversation/conversation-steps";
import { ConversationView } from "../../moltenterm-shell/conversation/conversation-view";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { MoltenButton } from "../../moltenterm-shell/suite/button";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const language = query.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
const say = (en: string, fr: string) => (language === "fr" ? fr : en);

const Width = Number(query.get("width")) || 1180;
const Height = Number(query.get("height")) || 640;
const Only = query.get("frame");
const Listed = query.get("state");

type Did = { secs: number; text?: string; call?: Partial<ConvToolCall> & Pick<ConvToolCall, "family"> };

const command = (target: string, secs: number, extra: Partial<ConvToolCall> = {}): Did => ({
    secs,
    call: { family: "command", target, ...extra },
});
const read = (target: string): Did => ({ secs: 0, call: { family: "read", target } });
const edit = (target: string, added: number, removed: number): Did => ({
    secs: 1,
    call: { family: "edit", target, added, removed },
});
const says = (secs: number, en: string, fr: string): Did => ({ secs, text: say(en, fr) });

const Thirty: Did[] = [
    command("gh issue view 12", 4),
    command("git status", 0),
    command("git fetch origin", 1),
    command("git worktree list", 0),
    read("src/cart/total.ts"),
    read("src/cart/total.test.ts"),
    says(6, "The total leaves the discount out.", "Le total oublie la remise."),
    edit("src/cart/total.ts", 12, 4),
    edit("src/cart/total.test.ts", 31, 2),
    command("npm test -- cart", 9, { error: true, result: "1 failed" }),
    says(5, "A rounding was missing.", "Un arrondi manquait."),
    edit("src/cart/total.ts", 3, 1),
    command("npm test -- cart", 8),
    read("src/cart/view.tsx"),
    read("src/cart/view.css"),
    edit("src/cart/view.tsx", 9, 6),
    command("npm run lint", 7),
    command("npm run types", 11),
    { secs: 0, call: { family: "search", target: "formatPrice" } },
    edit("src/price.ts", 2, 2),
    command("npm test", 42),
    command("git diff --stat", 0),
    command("git add src", 0),
    command("git commit -F message.txt", 2),
    command("git log -1", 0),
    command("git push origin fix/12-total", 3),
    command("gh pr create --draft --body-file body.md", 2),
    says(1, "The pull request is open.", "La PR est ouverte."),
    command("gh pr checks 14 --watch", 95),
    command("gh pr view 14 --json state", 1),
];

const Asked: Did = {
    secs: 20,
    call: {
        family: "question",
        asked: [
            {
                question: say("Can a promo code offer the shipping?", "Un code promo peut-il offrir la livraison ?"),
                answer: say("No, never", "Non, jamais"),
                answered: true,
            },
        ],
    },
};

const Request = () =>
    say(
        "The cart total is wrong when there is a discount, can you fix it?",
        "Le total du panier est faux quand il y a une remise, tu peux corriger ?"
    );
const Answer = () =>
    say(
        "Fixed: the discount now counts in the total, and the rounding is done once, at the end.\n\nAll the tests pass. The pull request is open as a draft.",
        "C'est corrigé : la remise compte maintenant dans le total, et l'arrondi se fait une seule fois, à la fin.\n\nTous les tests passent. La PR est ouverte en brouillon."
    );

const Now = Date.now();

// The records of a turn whose steps are these, the last of them just now. The calls are of one message of the agent, so that
// each is a step of its own.
function turnOf(key: string, did: Did[], extra: Partial<ConvTurn> = {}): ConvTurn {
    const total = did.slice(0, -1).reduce((sum, step) => sum + step.secs, 0);
    const start = Now - total * 1000;
    let at = start;
    const items: ConvItem[] = did.map((step, i) => {
        const began = at;
        at += step.secs * 1000;
        const live = !extra.ended && i === did.length - 1;
        const record = { key: `${key}:${i}`, rev: i + 1, at: began };
        return step.call == null
            ? { ...record, kind: "text", text: step.text }
            : { ...record, kind: "tool", msgid: key, tool: { name: step.call.family, done: !live, ...step.call } };
    });
    items.unshift({ key: `${key}:me`, rev: 1, kind: "user", text: Request(), at: start });
    if (extra.ended) {
        items.push({ key: `${key}:answer`, rev: did.length + 1, kind: "text", text: Answer(), at });
    }
    return { key, rev: did.length + 1, start, end: extra.ended ? at : undefined, items, ...extra };
}

const Planned = () => [
    say("Read the screens of the cart", "Lire les écrans du panier"),
    say("Write the test of the discount", "Écrire le test de la remise"),
    say("Fix the total", "Corriger le total"),
    say("Fix the rounding", "Corriger l'arrondi"),
    say("Update the screen", "Mettre à jour l'écran"),
    say("Check the prices shown", "Relire les prix affichés"),
    say("Run the style check", "Passer le contrôle du style"),
    say("Run every test", "Lancer tous les tests"),
    say("Write the description of the pull request", "Écrire la description de la PR"),
    say("Open the pull request", "Ouvrir la PR"),
];
const PlanDone = 7;

function planned(): ConvTurn {
    const items: ConvItem[] = [];
    let at = Now - 135_000;
    const start = at;
    for (let done = 0; done <= PlanDone; done++) {
        items.push({
            key: `plan:${done}`,
            rev: done + 1,
            kind: "plan",
            at,
            plan: Planned().map((text, i) => ({
                text,
                status: i < done ? "completed" : i === done ? "in_progress" : "pending",
            })),
        });
        at += (8 + done * 3) * 1000;
    }
    return {
        key: "plan",
        rev: items.length,
        start,
        items: [{ key: "plan:me", rev: 1, kind: "user", text: Request(), at: start }, ...items],
    };
}

const ready = (turns: ConvTurn[]): ConversationState => ({
    ...emptyConversation("ready"),
    rev: 100,
    session: { title: say("Fix the cart total", "Corriger le total du panier"), format: "claude" },
    turns,
});

const agentOf = (state: AgentStateInfo["state"]): AgentStateInfo => ({
    blockid: "preview-steps",
    version: 1,
    state,
    since: Now,
});

function memoryOf(state: ConversationState): ScrollMemory {
    const folds: Folds = {};
    for (const turn of state.turns) {
        for (const block of planTurn(turn, true).blocks) {
            if (block.kind === "work" && Listed === "folded") {
                folds[listFoldOf(block.key)] = false;
            }
            if (block.kind === "work" && Listed === "all") {
                folds[allFoldOf(block.key)] = true;
            }
        }
    }
    return { anchor: { following: true }, sizes: {}, folds };
}

const StepsAtFirst = 12;

type FrameSpec = { name: string; state: (steps: number) => ConversationState; live?: boolean };

const upTo = (steps: number) => Array.from({ length: steps }, (_, i) => Thirty[i % Thirty.length]);

const frames: FrameSpec[] = [
    { name: "done", state: () => ready([turnOf("done", Thirty, { ended: true })]) },
    { name: "live", live: true, state: (steps) => ready([turnOf("live", upTo(steps))]) },
    { name: "plan", live: true, state: () => ready([planned()]) },
    { name: "short", state: () => ready([turnOf("short", Thirty.slice(0, 6), { ended: true })]) },
    {
        name: "asked",
        state: () =>
            ready([turnOf("asked", [...Thirty.slice(0, 4), Asked, ...Thirty.slice(4, 14)], { ended: true })]),
    },
    {
        name: "long",
        live: true,
        state: (steps) => ready([turnOf("before", Thirty, { ended: true }), turnOf("long", upTo(steps))]),
    },
];

function Frame({ spec }: { spec: FrameSpec }) {
    const [steps, setSteps] = useState(StepsAtFirst);
    const [first] = useState(() => memoryOf(spec.state(StepsAtFirst)));
    return (
        <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2 text-11 text-muted">
                {spec.name}
                {spec.live && spec.name !== "plan" ? (
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        onClick={() => setSteps(steps + 1)}
                        data-testid={`steps-next-${spec.name}`}
                    >
                        Next step
                    </MoltenButton>
                ) : null}
            </div>
            <div
                className="flex overflow-hidden rounded-6 border border-border bg-surface-1"
                style={{ width: Width, height: Height }}
                data-testid={`steps-frame-${spec.name}`}
            >
                <ConversationView
                    state={spec.state(steps)}
                    agent={agentOf(spec.live ? "working" : "idle")}
                    memory={first}
                    blockId="preview-steps"
                />
            </div>
        </div>
    );
}

export function ConversationStepsPreview() {
    return (
        <div className="flex flex-col gap-6 p-4" data-testid="conversation-steps-preview">
            {frames
                .filter((frame) => !Only || Only === frame.name)
                .map((frame) => (
                    <Frame key={frame.name} spec={frame} />
                ))}
        </div>
    );
}
