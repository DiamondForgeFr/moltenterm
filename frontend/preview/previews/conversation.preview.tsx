// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation of an agent's session (FR-CONV-002, #3069) on invented data, in the states of the validated mockup of
// #3067: an agent at work from its plan, from what it says between its calls, a step unfolded, a call that waits for
// permission, a finished answer with its changes to review, a message with pictures, sub-agents, earlier messages, an
// empty session with its starting points, and the reasons there is no conversation. The frames hold the real view.
// ?lang=fr shows them in French, ?theme=light in the light theme, ?width=N sets their width (360 for the narrow one),
// ?height=N their height, and ?frame=<name> shows one frame alone. The terminal's own switch and the layer are in
// terminal-look.preview.tsx.

import { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import { CompanionImage } from "../../moltenterm-shell/companion/companion-tips-model";
import { listFoldOf } from "../../moltenterm-shell/conversation/conversation-folds";
import { Folds, ScrollMemory } from "../../moltenterm-shell/conversation/conversation-kept";
import { ProjectThing } from "../../moltenterm-shell/conversation/conversation-links";
import {
    ConversationLinks,
    ConversationLinksContext,
} from "../../moltenterm-shell/conversation/conversation-links-env";
import {
    conversationRows,
    ConversationState,
    ConvItem,
    ConvSubagent,
    ConvToolCall,
    ConvTurn,
    EarlierHeld,
    emptyConversation,
    NoEarlier,
} from "../../moltenterm-shell/conversation/conversation-model";
import { planTurn, WorkBlock } from "../../moltenterm-shell/conversation/conversation-steps";
import { ConversationView } from "../../moltenterm-shell/conversation/conversation-view";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";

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
const french = language === "fr";
const say = (en: string, fr: string) => (french ? fr : en);

const Width = Number(query.get("width")) || 1180;
const Height = Number(query.get("height")) || 640;
const Only = query.get("frame");

// The frames start a minute ago, so the clocks of what is still going on read seconds, as they would at work; the
// durations between records are fixed.
const T0 = Date.now() - 60_000;
const sec = (n: number) => T0 + n * 1000;

let nextKey = 0;
function item(kind: ConvItem["kind"], extra: Partial<ConvItem> = {}): ConvItem {
    nextKey += 1;
    return { key: `o${nextKey * 100}`, rev: nextKey, kind, ...extra };
}
const user = (value: string, extra: Partial<ConvItem> = {}) => item("user", { text: value, ...extra });
const said = (value: string, at: number) => item("text", { text: value, at: sec(at) });
const tool = (at: number, call: Partial<ConvToolCall> & Pick<ConvToolCall, "name" | "family">) =>
    item("tool", { at: sec(at), tool: { done: true, ...call } });
const plan = (at: number, steps: [string, string][]) =>
    item("plan", { at: sec(at), plan: steps.map(([text, status]) => ({ text, status })) });
const turn = (items: ConvItem[], extra: Partial<ConvTurn> = {}): ConvTurn => ({
    key: items[0].key,
    rev: items[items.length - 1].rev,
    start: sec(0),
    items,
    ...extra,
});
const ready = (turns: ConvTurn[], extra: Partial<ConversationState> = {}): ConversationState => ({
    ...emptyConversation("ready"),
    rev: 100,
    session: { title: say("Fix the cart total", "Corriger le total du panier"), format: "claude" },
    turns,
    ...extra,
});

const question = () =>
    user(
        say(
            "The cart total is wrong with a promo code. Can you fix it and add a test?",
            "Le total du panier est faux avec un code promo. Tu peux corriger et ajouter un test ?"
        ),
        { at: sec(0) }
    );

const Diff = [
    "@@ -41,9 +41,10 @@ export function total(cart: Cart) {",
    "     const lines = cart.lines.map(lineTotal);",
    "-    const promo = applyPromo(sum(lines), cart.promo);",
    "-    const shipping = shippingFor(cart, promo);",
    "-    return promo + shipping;",
    "+    const shipping = shippingFor(cart, sum(lines));",
    "+    return applyPromo(sum(lines) + shipping, cart.promo);",
    " }",
    "",
].join("\n");

const editTotal = (at: number, extra: Partial<ConvToolCall> = {}) =>
    tool(at, {
        name: "Edit",
        family: "edit",
        target: "src/cart/total.ts",
        added: 2,
        removed: 3,
        edits: [{ path: "src/cart/total.ts", kind: "update", added: 2, removed: 3, diff: Diff }],
        ...extra,
    });

const editTest = (at: number) =>
    tool(at, {
        name: "Write",
        family: "edit",
        target: "src/cart/total.test.ts",
        added: 12,
        edits: [
            {
                path: "src/cart/total.test.ts",
                kind: "add",
                added: 12,
                diff:
                    "@@ -0,0 +1,12 @@\n" +
                    '+import { total } from "./total";\n+\n' +
                    '+it("applies a promo code after the shipping", () => {\n' +
                    '+    const cart = { lines: [{ price: 40 }], shipping: 5, promo: "TEN" };\n' +
                    "+    expect(total(cart)).toBe(40.5);\n" +
                    "+});\n",
            },
        ],
    });

const runTests = (at: number, extra: Partial<ConvToolCall> = {}) =>
    tool(at, {
        name: "Bash",
        family: "command",
        target: "npm test -- cart",
        input: '{"command":"npm test -- cart","description":"Run the cart tests"}',
        result: "PASS src/cart/total.test.ts\n  applies a promo code after the shipping\n\nTests: 1 passed, 1 total",
        ...extra,
    });

// Work with many steps, from the agent's plan: two done, one on, five to come (the first two show, the others fold).
const fromPlan: ConversationState = ready([
    turn([
        question(),
        plan(2, [
            ["Find where the total is computed", "completed"],
            ["Apply the promo code after the shipping", "completed"],
            ["Add a test for a promo code with free shipping", "in_progress"],
            ["Check the invoice and the payment", "pending"],
            ["Update the checkout page", "pending"],
            ["Run the whole suite", "pending"],
            ["Update the changelog", "pending"],
            ["Open the pull request", "pending"],
        ]),
        tool(5, { name: "Read", family: "read", target: "src/cart/total.ts" }),
        tool(9, { name: "Grep", family: "search", target: "applyPromo" }),
        editTotal(21),
        editTest(34),
        runTests(40, { done: false, result: undefined }),
    ]),
]);

// Work read from what the agent says between its calls: no step to come, no total.
const fromNarration: ConversationState = ready([
    turn([
        question(),
        said(
            say("I'll start with how the total is computed.", "Je commence par voir comment le total est calculé."),
            2
        ),
        tool(4, { name: "Read", family: "read", target: "src/cart/total.ts" }),
        tool(7, { name: "Grep", family: "search", target: "applyPromo" }),
        said(
            say(
                "The promo code is applied before the shipping is added, so the total ignores it. I'll apply it last.",
                "Le code promo est appliqué avant l'ajout de la livraison, donc le total l'ignore. Je l'applique en dernier."
            ),
            12
        ),
        editTotal(20),
        said(say("Now a test for it.", "Maintenant un test pour ça."), 30),
        editTest(34),
        runTests(40, { done: false, result: undefined }),
    ]),
]);

const waitsForYou: ConversationState = ready([
    turn([
        question(),
        said(say("The change is in. I'll run the tests.", "La modification est faite. Je lance les tests."), 4),
        tool(6, { name: "Read", family: "read", target: "src/cart/total.ts" }),
        editTotal(20),
        said(say("Running the suite.", "Je lance la suite de tests."), 30),
        runTests(32, { done: false, approval: true, result: undefined }),
    ]),
]);

const finished: ConversationState = ready(
    [
        turn(
            [
                question(),
                said(
                    say(
                        "I'll start with how the total is computed.",
                        "Je commence par voir comment le total est calculé."
                    ),
                    2
                ),
                tool(4, { name: "Read", family: "read", target: "src/cart/total.ts" }),
                said(
                    say(
                        "The promo code is applied before the shipping is added. I'll apply it last.",
                        "Le code promo est appliqué avant l'ajout de la livraison. Je l'applique en dernier."
                    ),
                    12
                ),
                editTotal(20),
                said(say("Now a test for it.", "Maintenant un test pour ça."), 30),
                editTest(34),
                runTests(40),
                said(
                    say(
                        "The total now applies the promo code last, so the cart, the payment and the invoice show the same amount.\n\n" +
                            "- the fix is in `src/cart/total.ts`\n" +
                            "- a test covers a promo code with free shipping\n\n" +
                            "```ts\nexport function total(cart: Cart) {\n  return applyPromo(cart.subtotal + cart.shipping, cart.promo);\n}\n```\n\n" +
                            "The notes are in [the pricing guide](https://example.invalid/docs/pricing). One thing is left for you: apply the database update before going live.",
                        "Le total applique maintenant le code promo en dernier : le panier, le paiement et la facture affichent le même montant.\n\n" +
                            "- la correction est dans `src/cart/total.ts`\n" +
                            "- un test couvre un code promo avec livraison offerte\n\n" +
                            "```ts\nexport function total(cart: Cart) {\n  return applyPromo(cart.subtotal + cart.shipping, cart.promo);\n}\n```\n\n" +
                            "Les notes sont dans [le guide des prix](https://example.invalid/docs/pricing). Il reste une chose pour vous : appliquer la mise à jour de la base avant la mise en ligne."
                    ),
                    47
                ),
            ],
            { ended: true, end: sec(48) }
        ),
        turn(
            [
                user(say("Thanks. Anything about the invoice?", "Merci. Et la facture ?"), { at: sec(80) }),
                item("unknown", { text: "system future", count: 1 }),
                said(
                    say(
                        "The invoice reads the same total, nothing to change.",
                        "La facture lit le même total, rien à changer."
                    ),
                    86
                ),
            ],
            { ended: true, start: sec(80), end: sec(87) }
        ),
        turn(
            [
                user(say("Now rename the helper.", "Maintenant renomme la fonction."), { at: sec(120) }),
                said(say("Renaming it everywhere.", "Je la renomme partout."), 122),
                tool(124, {
                    name: "Edit",
                    family: "edit",
                    target: "src/cart/total.ts",
                    added: 1,
                    removed: 1,
                    error: true,
                }),
            ],
            { ended: true, interrupted: true, start: sec(120), end: sec(130) }
        ),
    ],
    { earlier: true }
);

// The first turn of the session above, on its own: a finished answer with its changes to review.
const answered: ConversationState = ready([finished.turns[0]]);

// A message with pictures: two that open, one that cannot be read.
const withImages: ConversationState = ready([
    turn(
        [
            user(
                say(
                    "The total looks like this on the checkout page. Same on the invoice?",
                    "Le total ressemble à ça sur la page de paiement. Pareil sur la facture ?"
                ),
                {
                    at: sec(0),
                    images: [
                        { n: 1, at: sec(0) },
                        { n: 2, at: sec(0) },
                        { n: 9, at: sec(0) },
                    ],
                }
            ),
            said(
                say(
                    "Yes: both show the amount before the promo code. The fix covers the two pages.",
                    "Oui : les deux montrent le montant avant le code promo. La correction couvre les deux pages."
                ),
                6
            ),
        ],
        { ended: true, end: sec(7) }
    ),
]);

const subagents: ConvSubagent[] = [
    {
        id: "s1",
        description: say("Review the cart changes", "Relire les changements du panier"),
        state: "running",
        started: sec(30),
    },
    {
        id: "s2",
        description: say("Search the logs for the failed payments", "Chercher les paiements échoués dans les journaux"),
        state: "done",
        started: sec(5),
        ended: sec(47),
    },
    {
        id: "s3",
        description: say("Run the end-to-end suite", "Lancer la suite de bout en bout"),
        state: "running",
        waiting: true,
        started: sec(30),
    },
    { id: "s4", kind: "general-purpose", state: "failed", started: sec(12), ended: sec(20) },
];

const withSubagents: ConversationState = { ...fromNarration, subagents };

const withQueue: ConversationState = ready([
    turn([
        question(),
        said(say("Reading the tests first.", "Je lis d'abord les tests."), 2),
        tool(4, { name: "Read", family: "read", target: "src/cart/total.test.ts" }),
        runTests(8, { done: false, result: undefined }),
        item("queued", { text: say("Also add a case with two codes.", "Ajoute aussi un cas avec deux codes.") }),
    ]),
]);

// A step named by its call, whose command is longer than any panel.
const longCommand: ConversationState = ready([
    turn([
        question(),
        tool(4, {
            name: "Bash",
            family: "command",
            target: "cd packages/checkout && npm run build && npm test -- --run src/cart src/invoice src/payment --reporter=verbose",
            done: false,
        }),
    ]),
]);

const compacted: ConversationState = ready(
    [
        turn([question(), said(say("The fix is in.", "La correction est faite."), 3), item("compact")], {
            ended: true,
            end: sec(4),
        }),
        turn(
            [
                user(say("Continue with the invoice.", "Continue avec la facture."), { at: sec(20) }),
                item("clear"),
                said(say("On it.", "J'y vais."), 22),
            ],
            {
                start: sec(20),
            }
        ),
    ],
    { ended: true }
);

// What the links of an answer say (FR-CONV-009, #3172), over an invented project.
const Shop = "https://github.com/acme/shop";
const linkThing = (
    kind: ProjectThing["kind"],
    number: number,
    extra: Partial<ProjectThing>
): [number, ProjectThing] => [
    number,
    { kind, number, url: `${Shop}/${kind === "pr" ? "pull" : "issues"}/${number}`, ...extra },
];
const links: ConversationLinks = {
    project: {
        url: Shop,
        things: new Map([
            linkThing("pr", 412, {
                title: say("Fix the total with a promo code", "Corriger le total avec un code promo"),
                state: "ready",
                checks: 4,
                listed: true,
            }),
            linkThing("pr", 405, {
                title: say("Split the shipping from the total", "Séparer la livraison du total"),
                state: "merged",
                mergedat: "2026-12-29T10:00:00Z",
            }),
            linkThing("pr", 415, {
                title: say("Show the discount", "Afficher la remise"),
                state: "draft",
                listed: true,
            }),
            linkThing("pr", 390, { title: say("Another way", "Une autre piste"), state: "closed" }),
            linkThing("ticket", 398, {
                title: say("The cart total ignores the promo code", "Le total du panier ignore le code promo"),
                state: "open",
                status: "In review",
            }),
            linkThing("ticket", 377, { title: say("Round the amounts", "Arrondir les montants"), state: "closed" }),
        ]),
    },
    openThing: (thing) => console.log("open", thing.kind, thing.number),
    openFile: (target) => console.log("open", target.path, target.line),
};

const withLinks: ConversationState = ready([
    turn(
        [
            question(),
            said(
                say(
                    `The fix is ready to read:\n\n- [PR #412](${Shop}/pull/412) is ready to merge, and closes #398.\n` +
                        "- It follows PR #405, already merged. PR #415 is open, #390 and #377 are closed, and #12 is a number MoltenTerm does not know.\n" +
                        "- The total is in [total.ts:42](src/cart/total.ts:42), and the page runs here: http://localhost:5173/cart\n" +
                        "- I followed [the discount guide](https://docs.example.org/discounts), and https://docs.example.org/rounding for the amounts.\n" +
                        "- The code is at [github.com/acme/shop](https://evil.example.net/acme).",
                    `La correction est prête à relire :\n\n- La [PR #412](${Shop}/pull/412) est prête à fusionner, et ferme #398.\n` +
                        "- Elle suit la PR #405, déjà fusionnée. La PR #415 est en cours, #390 et #377 sont fermés, et #12 est un numéro que MoltenTerm ne connaît pas.\n" +
                        "- Le calcul est dans [total.ts:42](src/cart/total.ts:42), et l'aperçu tourne ici : http://localhost:5173/cart\n" +
                        "- J'ai suivi [la documentation des remises](https://docs.example.org/discounts), et https://docs.example.org/rounding pour les montants.\n" +
                        "- Le code est sur [github.com/acme/shop](https://evil.example.net/acme)."
                ),
                4
            ),
        ],
        { ended: true, end: sec(5) }
    ),
]);

// The GitHub pages an answer names (#3208): of another repository, and of the open project in the table's last column.
const Site = "https://github.com/acme/site";
const Storefront = "https://github.com/northwind-commerce/storefront-checkout-service";
const LongFile = "checkout-summary-with-promo-codes-and-shipping.test.tsx#L128";
const GithubPages: [string, string][] = [
    [say("Run", "Exécution"), "/actions/runs/123456789"],
    [say("Job", "Job"), "/actions/runs/123456789/job/987654"],
    ["Pull request", "/pull/88"],
    ["Ticket", "/issues/21"],
    ["Commit", "/commit/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"],
    ["Version", "/releases/tag/v2.4.0"],
    [say("Branch", "Branche"), "/tree/feature/88-code-promo"],
    [say("Comparison", "Comparaison"), "/compare/v2.3.0...v2.4.0"],
    [say("File", "Fichier"), "/blob/main/src/cart/total.ts#L42"],
    [say("Repository", "Dépôt"), ""],
];

const withGithub: ConversationState = ready([
    turn(
        [
            question(),
            said(
                say(
                    `Open ${Site}/actions/runs/123456789, then click "Review deployments". I carry on as soon as it is done.\n\n` +
                        `The promo code fix is out. ${Site}/pull/88 closes ${Site}/issues/21, with ${Site}/commit/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678 and ${Site}/commit/9f8e7d6c5b4a39281706f5e4d3c2b1a098765432.\n\n` +
                        `- Here, ${Shop}/pull/412 takes the new version.\n` +
                        `- The total: ${Site}/blob/main/src/cart/total.ts#L42 there, [total.ts:42](src/cart/total.ts:42) here.\n` +
                        `- I followed [the release](${Site}/actions/runs/123456789) to its end.\n` +
                        `- A long name: ${Storefront}/blob/main/src/checkout/${LongFile}, and its branch ${Storefront}/tree/feature/2041-round-the-amounts-before-the-delivery.\n\n`,
                    `Ouvre ${Site}/actions/runs/123456789, puis clique sur « Review deployments ». Je reprends dès que c'est fait.\n\n` +
                        `Le correctif du code promo est parti. ${Site}/pull/88 ferme ${Site}/issues/21, avec ${Site}/commit/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678 et ${Site}/commit/9f8e7d6c5b4a39281706f5e4d3c2b1a098765432.\n\n` +
                        `- Ici, ${Shop}/pull/412 reprend la nouvelle version.\n` +
                        `- Le calcul : ${Site}/blob/main/src/cart/total.ts#L42 là-bas, [total.ts:42](src/cart/total.ts:42) ici.\n` +
                        `- J'ai suivi [la publication](${Site}/actions/runs/123456789) jusqu'au bout.\n` +
                        `- Un nom long : ${Storefront}/blob/main/src/checkout/${LongFile}, et sa branche ${Storefront}/tree/feature/2041-arrondir-les-montants-avant-la-livraison.\n\n`
                ) +
                    `| ${say("Page", "Page")} | ${say("Another repository", "Autre dépôt")} | ${say("Open project", "Projet ouvert")} |\n| - | - | - |\n` +
                    GithubPages.map(([name, path]) => `| ${name} | ${Site}${path} | ${Shop}${path} |\n`).join("") +
                    `| ${say("Long name", "Nom long")} | ${Storefront}/blob/main/${LongFile} | ${Shop}/compare/release/2.3.0-rc.1...feature/2041-round-the-amounts |\n\n` +
                    `- [github.com/acme/site/actions/runs/123456789](https://evil.example.net/acme)\n` +
                    `- [acme/site#88](https://github.com/acme-pay/site/pull/88)\n` +
                    `- https://github.com.example.net/acme/site/actions/runs/123456789\n` +
                    `- ${Site}/settings/environments\n` +
                    `- [${say("the settings", "les réglages")}](${Site}/settings/environments)`,
                4
            ),
        ],
        { ended: true, end: sec(5) }
    ),
]);

// Earlier messages that were read before the window (conversation-earlier.ts): a few of them above, and more still.
const earlierTurns: ConvTurn[] = [
    turn(
        [
            user(say("Where is the shipping computed?", "Où est calculée la livraison ?"), { at: sec(-400) }),
            said(
                say("In `shippingFor`, in `src/cart/shipping.ts`.", "Dans `shippingFor`, dans `src/cart/shipping.ts`."),
                -396
            ),
        ],
        { ended: true, start: sec(-400), end: sec(-395) }
    ),
    turn(
        [
            user(say("And the promo codes?", "Et les codes promo ?"), { at: sec(-300) }),
            said(say("`applyPromo` reads them from the cart.", "`applyPromo` les lit dans le panier."), -296),
        ],
        { ended: true, start: sec(-300), end: sec(-295) }
    ),
];
const earlierHeld: EarlierHeld = { ...NoEarlier, turns: earlierTurns, more: true };
const earlierEnd: EarlierHeld = { ...NoEarlier, turns: earlierTurns, terminal: true };

const agentOf = (state: AgentStateInfo["state"], extra: Partial<AgentStateInfo> = {}): AgentStateInfo => ({
    blockid: "preview-terminal",
    version: 1,
    state,
    since: sec(0),
    ...extra,
});

// A small synthetic picture for the images of the frames: nothing of anyone's.
function syntheticImage(n: number): Promise<CompanionImage> {
    if (n > 5) {
        return Promise.reject(new Error("no such image"));
    }
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 400;
    const ctx = canvas.getContext("2d");
    const fill = ctx.createLinearGradient(0, 0, 640, 400);
    fill.addColorStop(0, "#27303f");
    fill.addColorStop(1, "#4a3a5c");
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, 640, 400);
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    ctx.fillRect(24, 24, 160, 352);
    for (let i = 0; i < 6; i++) {
        ctx.fillStyle = i === n % 6 ? "rgba(255,170,90,0.85)" : "rgba(255,255,255,0.35)";
        ctx.fillRect(40, 48 + i * 40, 128, 14);
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        ctx.fillRect(216, 48 + i * 40, 280 + ((i * 53) % 120), 14);
    }
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    ctx.font = "20px sans-serif";
    ctx.fillText(`Synthetic screenshot #${n}`, 216, 352);
    return Promise.resolve({ mime: "image/png", data: canvas.toDataURL("image/png").split(",")[1] });
}

// The folds of a frame, set the way the developer would: the key of a step is the key of its work block and its own.
function unfoldedStep(state: ConversationState, which: "first" | "last" | "all"): ScrollMemory {
    const last = state.turns[state.turns.length - 1];
    const block = planTurn(last, true).blocks.find((b): b is WorkBlock => b.kind === "work");
    const steps = which === "last" ? block.steps.slice(-1) : which === "first" ? block.steps.slice(0, 1) : block.steps;
    const folds: Folds = {};
    for (const step of steps) {
        folds[`${block.key}/${step.key}`] = true;
    }
    return { anchor: { following: true }, sizes: {}, folds };
}

function foldedList(state: ConversationState): ScrollMemory {
    const block = planTurn(state.turns[state.turns.length - 1], true).blocks.find(
        (b): b is WorkBlock => b.kind === "work"
    );
    return { anchor: { following: true }, sizes: {}, folds: { [listFoldOf(block.key)]: false } };
}

// The list opens on its first turn instead of its end, so the developer is "scrolled up": the control that goes back to the
// end, with the step the agent is on, takes the place of the state line.
function firstTurnKey(state: ConversationState, earlier: EarlierHeld): string {
    return conversationRows(state, earlier).find((row) => row.kind === "turn").key;
}

type FrameSpec = {
    name: string;
    state: ConversationState;
    agent?: AgentStateInfo;
    earlier?: EarlierHeld;
    memory?: ScrollMemory;
    starts?: boolean;
    images?: boolean;
    terminal?: boolean;
};

const frames: FrameSpec[] = [
    { name: "work", state: fromPlan, agent: agentOf("working") },
    { name: "narration", state: fromNarration, agent: agentOf("working") },
    { name: "unfolded", state: fromNarration, agent: agentOf("working"), memory: unfoldedStep(fromNarration, "all") },
    // The steps folded in one line: nothing in view says the agent works, so the line under the list does.
    { name: "folded", state: fromNarration, agent: agentOf("working"), memory: foldedList(fromNarration) },
    { name: "command", state: longCommand, agent: agentOf("working") },
    { name: "permission", state: waitsForYou, agent: agentOf("waiting", { message: "Allow npm test -- cart?" }) },
    { name: "done", state: answered, agent: agentOf("idle"), terminal: true },
    {
        name: "unfolded-done",
        state: answered,
        agent: agentOf("idle"),
        memory: unfoldedStep(answered, "all"),
        terminal: true,
    },
    { name: "turns", state: finished, agent: agentOf("idle"), terminal: true },
    { name: "links", state: withLinks, agent: agentOf("idle") },
    { name: "github", state: withGithub, agent: agentOf("idle") },
    { name: "images", state: withImages, agent: agentOf("idle"), images: true },
    { name: "subagents", state: withSubagents, agent: agentOf("working"), earlier: earlierHeld },
    { name: "earlier", state: finished, agent: agentOf("idle"), earlier: earlierEnd, terminal: true },
    {
        name: "scrolled",
        state: withSubagents,
        agent: agentOf("working"),
        earlier: earlierHeld,
        memory: { anchor: { following: false, key: firstTurnKey(withSubagents, earlierHeld), offset: 0 }, sizes: {} },
    },
    { name: "queued", state: withQueue, agent: agentOf("working") },
    { name: "compacted", state: compacted, agent: agentOf("working") },
    {
        name: "stopped",
        state: fromNarration,
        agent: agentOf("error", {
            message: say("Usage limit reached. Resets at 18:00.", "Limite d'usage atteinte. Reprise à 18:00."),
        }),
    },
    { name: "empty", state: ready([]), starts: true },
    { name: "nofield", state: ready([]) },
    { name: "loading", state: emptyConversation() },
    {
        name: "reason",
        state: {
            ...emptyConversation("reason"),
            message: "MoltenTerm has not found this agent's session yet.",
            messagetext: { code: "conversation.searching" },
        },
    },
    {
        name: "unsupported",
        state: {
            ...emptyConversation("reason"),
            message: "This version of the agent writes a session MoltenTerm cannot read (Claude Code 9.9).",
            messagetext: { code: "conversation.unsupported", vars: { format: "Claude Code 9.9" } },
        },
    },
];

function Frame({ spec }: { spec: FrameSpec }) {
    return (
        <div className="flex flex-col gap-1">
            <div className="text-11 text-muted">{spec.name}</div>
            <div
                className="flex overflow-hidden rounded-6 border border-border bg-surface-1"
                style={{ width: Width, height: Height }}
                data-testid={`conversation-frame-${spec.name}`}
            >
                <ConversationLinksContext.Provider value={links}>
                    <ConversationView
                        state={spec.state}
                        agent={spec.agent}
                        earlier={spec.earlier}
                        memory={spec.memory}
                        blockId="preview-terminal"
                        loadImage={spec.images ? syntheticImage : undefined}
                        onLink={(url) => console.log("open", url)}
                        onShowTerminal={spec.terminal ? () => console.log("show the terminal") : undefined}
                        onLoadEarlier={() => console.log("load earlier")}
                        onStart={spec.starts ? (text) => console.log("start", text) : undefined}
                    />
                </ConversationLinksContext.Provider>
            </div>
        </div>
    );
}

export function ConversationPreview() {
    return (
        <div className="flex flex-col gap-6 p-4" data-testid="conversation-preview">
            {frames
                .filter((frame) => !Only || Only === frame.name)
                .map((frame) => (
                    <Frame key={frame.name} spec={frame} />
                ))}
        </div>
    );
}
