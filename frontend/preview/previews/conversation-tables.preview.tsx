// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The tables of the agent's text (#3227) on invented data: the four cases of the validated mockup ("state", "plain", "num",
// "text") and the ones it does not draw ("nested", "odd", "long", "many", "wide"). The buttons over a frame write the answer
// again, whole or a few characters at a time, end the turn, and say something after it.
// ?frame=<name> shows one frame alone, ?lang=fr the French, ?theme=light the light theme, ?width=N the width of the
// conversation (430 for the mockup's narrow view), ?height=N its height, ?empty=1 starts before the answer.

import { useEffect, useState } from "react";
import { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import type { ProjectThing } from "../../moltenterm-shell/conversation/conversation-links";
import { ConversationLinksContext } from "../../moltenterm-shell/conversation/conversation-links-env";
import {
    ConversationState,
    ConvItem,
    ConvTurn,
    emptyConversation,
} from "../../moltenterm-shell/conversation/conversation-model";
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

const Width = Number(query.get("width")) || 800;
const Height = Number(query.get("height")) || 720;
const Only = query.get("frame");
const Empty = query.get("empty") === "1";

const Shop = "https://github.com/acme/shop";
const thing = (kind: ProjectThing["kind"], number: number): [number, ProjectThing] => [
    number,
    { kind, number, url: `${Shop}/${kind === "pr" ? "pull" : "issues"}/${number}` },
];
const links = {
    project: {
        url: Shop,
        things: new Map([
            thing("pr", 41),
            thing("pr", 42),
            thing("pr", 43),
            thing("ticket", 44),
            thing("ticket", 45),
            thing("ticket", 46),
        ]),
    },
    openThing: () => {},
    openFile: () => {},
};

const Cases: Record<string, string> = {
    state: say(
        `Here is where each piece of work is:

| Subject | Where it is |
| --- | --- |
| Message refused by mistake (PR #41) | ⏳ Full checks in progress |
| Draft shared by the terminal and the conversation (PR #42) | ❌ Two defects to fix after the review |
| Permission requests (PR #43) | ✅ Review done, nothing blocking |
| Answers in view and number of agents (#44, #45) | ⏳ Being built |
| Tables that are easy to read (#46) | 👉 Waits for your word on the mockup |
| Real trials | ⬜ After the fixes |

Nothing to merge for now.`,
        `Voici où en est chaque chantier :

| Sujet | Où ça en est |
| --- | --- |
| Message refusé à tort (PR #41) | ⏳ Vérifications complètes en cours |
| Brouillon partagé entre terminal et conversation (PR #42) | ❌ Deux défauts à corriger après la relecture |
| Demandes d'autorisation (PR #43) | ✅ Relecture terminée, rien de bloquant |
| Réponses visibles et nombre d'agents (#44, #45) | ⏳ En construction |
| Tableaux faciles à lire (#46) | 👉 Attend ton avis sur la maquette |
| Essais réels | ⬜ Après les corrections |

Rien à fusionner pour l'instant.`
    ),
    plain: `Quatre chantiers avancent en même temps :

| Sujet | Où ça en est |
| --- | --- |
| Message refusé à tort (PR #41) | Vérifications complètes en cours |
| Brouillon partagé entre terminal et conversation (PR #42) | Relecture en cours, puis essai avec un vrai agent |
| Demandes d'autorisation (PR #43) | Dernière relecture en cours |
| Réponses visibles et nombre d'agents (#44, #45) | En construction |`,
    num: `Le temps de chaque suite de tests, avant et après :

| Suite | Tests | Avant | Après |
| --- | --- | --- | --- |
| Interface | 21 896 | 6 min 10 s | 2 min 05 s |
| Serveur | 4 312 | 3 min 02 s | 58 s |
| Types | 1 | 41 s | 39 s |

Le gain vient surtout de l'interface.`,
    text: `Trois façons de garder les brouillons :

| Solution | Ce que ça apporte | Ce que ça coûte |
| --- | --- | --- |
| Dans la fenêtre | Rien à construire : le texte reste là où on l'écrit. | Perdu si la fenêtre se ferme, et différent d'une fenêtre à l'autre. |
| Dans l'application | Le même texte partout, même après un redémarrage. | Il faut joindre les deux versions quand on écrit des deux côtés. |
| Chez l'agent | Toujours exact, puisque c'est son propre champ. | Illisible pendant qu'il travaille ou pose une question. |`,
    nested: `- A table in a list:

  | File | State |
  | --- | --- |
  | \`total.ts\` | ✅ Done |
  | \`code.ts\` | ⏳ Being written |

> And in a quote:
>
> | Step | Time |
> | --- | --- |
> | Build | 41 s |
> | Tests | 2 min 05 s |

| One column |
| --- |
| The first row |
| ⬜ The second, with a mark |`,
    odd: `| Case | What it holds | State |
| --- | :-: | --- |
| An empty cell | | Open |
| **Bold**, \`code\` and *emphasis* | a **strong** word and \`npm test\` | Open |
| Waits for #44, then goes on (see PR #41). | 🚀 an emoji nobody reads | ⏳ |
| A number nobody knows (#7, #8) | ✅ then ❌ | Closed |
| | no subject | Closed |`,
    long: `| Link | Where |
| --- | --- |
| The guide | https://docs.example.org/${"a-very-long-path/".repeat(12)}page |
| The file | [src/checkout](src/checkout/summary-with-promo-codes-and-shipping-costs.test.tsx:128) and \`frontend/checkout/summary-with-promo-codes-and-shipping-costs.test.tsx\` |
| Another place | [github.com/acme](https://evil.example.net/${"x".repeat(200)}) |`,
    many: `| Row | Value | Note |
| --- | --- | --- |
${Array.from({ length: 200 }, (_, i) => `| Row ${i + 1} | ${(i * 37) % 1000} | ${i % 3 === 0 ? "✅ Done" : "⬜ To do"} |`).join("\n")}`,
    wide: `| Package | Version | Licence | Size | Downloads | Last release | State | Maintainers |
| --- | --- | --- | --- | --- | --- | --- | --- |
| first-package | 1.2.0 | Apache-2.0 | 12 kB | 1,200,345 | 3 days | ✅ Maintained | Seventeen |
| second-package | 0.9.1 | MIT | 1.4 MB | 980 | 2 years | ❌ Abandoned | One |`,
};

const Now = Date.now();

function stateOf(name: string, text: string, over: boolean, after: boolean): ConversationState {
    const items: ConvItem[] = [
        { key: `${name}:me`, rev: 1, kind: "user", text: say("Where are we?", "Où en est-on ?"), at: Now },
    ];
    if (text !== "") {
        items.push({ key: `${name}:1`, rev: 1 + text.length, kind: "text", text, at: Now });
    }
    const turn: ConvTurn = {
        key: name,
        rev: items.length + text.length,
        start: Now,
        end: over ? Now : undefined,
        ended: over,
        items,
    };
    const next: ConvTurn = {
        key: `${name}-next`,
        rev: 1,
        start: Now,
        ended: false,
        items: [{ key: `${name}-next:me`, rev: 1, kind: "user", text: "Go on.", at: Now }],
    };
    return { ...emptyConversation("ready"), rev: text.length, turns: after ? [turn, next] : [turn] };
}

const WriteStep = 9;
const WriteEveryMs = 60;

function Frame({ name }: { name: string }) {
    const whole = Cases[name];
    const [length, setLength] = useState(Empty ? 0 : whole.length);
    const [writing, setWriting] = useState(false);
    const [over, setOver] = useState(!Empty);
    const [after, setAfter] = useState(false);
    const [opened, setOpened] = useState(0);
    useEffect(() => {
        if (!writing) {
            return;
        }
        const timer = setInterval(() => setLength((now) => Math.min(now + WriteStep, whole.length)), WriteEveryMs);
        return () => clearInterval(timer);
    }, [writing]);
    const agent: AgentStateInfo = {
        blockid: "preview-tables",
        version: 1,
        state: over && !after ? "idle" : "working",
        since: Now,
    };
    const button = (action: string, label: string, onClick: () => void) => (
        <MoltenButton variant="secondary" size="sm" onClick={onClick} data-testid={`tables-${action}-${name}`}>
            {label}
        </MoltenButton>
    );
    return (
        <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2 text-11 text-muted">
                {name}
                {button("whole", "Answer at once", () => setLength(whole.length))}
                {button("write", "Write it", () => setWriting(true))}
                {button("end", "End the turn", () => setOver(true))}
                {button("next", "Next turn", () => setAfter(true))}
                {button("open", "Open again", () => setOpened(opened + 1))}
            </div>
            <div
                className="flex overflow-hidden rounded-6 border border-border bg-surface-1"
                style={{ width: Width, height: Height }}
                data-testid={`tables-frame-${name}`}
            >
                <ConversationView
                    key={opened}
                    state={stateOf(name, whole.slice(0, length), over, after)}
                    agent={agent}
                    blockId="preview-tables"
                    onLink={() => {}}
                />
            </div>
        </div>
    );
}

export function ConversationTablesPreview() {
    return (
        <ConversationLinksContext.Provider value={links}>
            <div className="flex flex-col gap-6 p-4" data-testid="conversation-tables-preview">
                {Object.keys(Cases)
                    .filter((name) => !Only || Only === name)
                    .map((name) => (
                        <Frame key={name} name={name} />
                    ))}
            </div>
        </ConversationLinksContext.Provider>
    );
}
