// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What sits inside a framed surface, flat (#2760), on invented data: the banners of a block (a Callout directly in a block's
// body, in its rows, nested in a padded wrapper, and on a page's ground, where it keeps its box), the strips and questions of
// the companion and Brokk, the activity popover's load strip, the agent chooser's cards of the Library, and the setup
// board's cards. ?surface=callouts|strips|choose|board picks the page (callouts by default), ?lang=fr shows French,
// ?theme=light the light theme, ?w= the width of the frame (640 px by default). The Integration panel's merge result is
// ?preview=reviews-sections&after=1.

import { ActivityLoadStrip } from "../../moltenterm-shell/activity/activity-icon";
import { BrokkPermissionCard, BrokkQuestionCard } from "../../moltenterm-shell/boss/brokk-permission";
import type { PermissionAsk } from "../../moltenterm-shell/boss/brokk-talk-model";
import { PermitRequestCard } from "../../moltenterm-shell/companion/companion-permission";
import { I18nModel, useT } from "../../moltenterm-shell/i18n/i18n";
import { SetupBlock } from "../../moltenterm-shell/mission/release-setup-block";
import { BoardCards } from "../../moltenterm-shell/mission/release-setup-board";
import type { BoardItem } from "../../moltenterm-shell/mission/release-setup-board-model";
import { Callout } from "../../moltenterm-shell/suite/labels";
import { BlockCount, BlockRows, SectionBlock } from "../../moltenterm-shell/suite/suite";
import { suiteIcon } from "../../moltenterm-shell/suite/suite-icons";

import "../../moltenterm-shell/activity/activity-icon.css";
import "../../moltenterm-shell/boss/brokk-group.css";
import "../../moltenterm-shell/companion/companion-permit.css";
import "../../moltenterm-shell/library/library.css";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const params = new URLSearchParams(globalThis.location?.search);
const language = params.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
if (params.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const french = language === "fr";
const text = (en: string, fr: string) => (french ? fr : en);
const width = Number(params.get("w")) || 640;
const surface = params.get("surface") ?? "callouts";

function Row({ title, detail }: { title: string; detail: string }) {
    return (
        <div className="flex items-baseline gap-2 px-4 py-2.5 text-12">
            <span className="font-medium text-primary">{title}</span>
            <span className="text-muted">{detail}</span>
        </div>
    );
}

function Callouts() {
    return (
        <>
            <SectionBlock
                icon={suiteIcon("ci")}
                title={text("In a block's body", "Dans le corps d'un bloc")}
                count={<BlockCount>3</BlockCount>}
            >
                <Callout tone="danger" compact>
                    {text(
                        "The workflow runs could not be read: the token was refused.",
                        "Les exécutions du workflow n'ont pas pu être lues : le jeton a été refusé."
                    )}
                </Callout>
                <Callout tone="warning" plain>
                    {text(
                        "2 steps need a token before they can run.",
                        "2 étapes ont besoin d'un jeton avant de pouvoir tourner."
                    )}
                </Callout>
                <Callout tone="info">
                    {text(
                        "The release notes are drafted from the merged pull requests.",
                        "Les notes de version sont rédigées à partir des pull requests fusionnées."
                    )}
                </Callout>
                <p className="m-0 text-12 text-secondary">
                    {text("A line of the block that follows the banners.", "Une ligne du bloc, après les bandeaux.")}
                </p>
            </SectionBlock>
            <SectionBlock
                icon={suiteIcon("release")}
                title={text("Among a block's rows", "Parmi les lignes d'un bloc")}
                count={<BlockCount>3</BlockCount>}
            >
                <BlockRows>
                    <Row title="#415" detail={text("A faster search index", "Un index de recherche plus rapide")} />
                    <Callout tone="warning" compact>
                        {text("This pull request waits for a rebase.", "Cette pull request attend un rebase.")}
                    </Callout>
                    <Row title="#403" detail={text("Offline drafts", "Brouillons hors ligne")} />
                </BlockRows>
            </SectionBlock>
            <SectionBlock
                icon={suiteIcon("configuration")}
                title={text("In a padded wrapper", "Dans un conteneur à marges")}
            >
                <div className="flex flex-col gap-2 px-1">
                    <p className="m-0 text-12 text-secondary">{text("Fields of the block.", "Les champs du bloc.")}</p>
                    <Callout tone="danger" compact role="alert">
                        {text("The system keychain refused the secret.", "Le trousseau du système a refusé le secret.")}
                    </Callout>
                </div>
            </SectionBlock>
            <div className="flex flex-col gap-2" data-testid="callouts-ground">
                <div className="text-11 font-semibold text-muted">
                    {text("On a page's ground: the box stays", "Sur le fond d'une page : le cadre reste")}
                </div>
                <Callout tone="warning">
                    {text(
                        "2 steps need a token before they can run.",
                        "2 étapes ont besoin d'un jeton avant de pouvoir tourner."
                    )}
                </Callout>
                <Callout tone="danger" compact>
                    {text("The workflow runs could not be read.", "Les exécutions du workflow n'ont pas pu être lues.")}
                </Callout>
            </div>
        </>
    );
}

const Ask: PermissionAsk = {
    id: "ask-1",
    blockid: "agent-1",
    agent: "claude",
    tool: "Bash",
    kind: "command",
    subject: "npm run test:pre-push",
    at: 0,
};

const Question: PermissionAsk = {
    id: "ask-2",
    blockid: "agent-1",
    agent: "claude",
    tool: "AskUserQuestion",
    kind: "question",
    subject: "",
    at: 0,
    questions: [
        {
            question: "Which branch should the release start from?",
            header: "Release",
            options: [
                { label: "develop", description: "The working branch" },
                { label: "main", description: "What is published now" },
            ],
        },
    ],
} as PermissionAsk;

function Strips() {
    const t = useT();
    return (
        <>
            <SectionBlock icon={suiteIcon("verification")} title={text("Permissions", "Permissions")}>
                <PermitRequestCard
                    read
                    onSeen={() => {}}
                    onOpenRisk={() => {}}
                    onBack={() => {}}
                    request={{
                        id: "p1",
                        blockid: "agent-1",
                        tool: "Bash",
                        toolinput: { command: "rm -rf build" },
                        cwd: "/atelier",
                        at: 0,
                        state: "terminal",
                        reason: "destructive",
                    }}
                    t={t}
                    agent="Ada"
                    now={0}
                    onAnswer={() => {}}
                    onShowTerminal={() => {}}
                />
            </SectionBlock>
            <div className="df-popover flex flex-col gap-3 p-3" data-testid="brokk-frame">
                <div className="text-11 font-semibold text-muted">
                    {text("Brokk's talk window", "La fenêtre de Brokk")}
                </div>
                <BrokkQuestionCard
                    ask={Question}
                    name="Ada"
                    picks={{}}
                    answering={false}
                    onPicks={() => {}}
                    onSend={() => {}}
                />
                <BrokkPermissionCard ask={Ask} name="Ada" onAnswer={() => {}} />
            </div>
            <div className="df-popover mt-act-pop flex flex-col px-3.5 py-3" data-testid="activity-frame">
                <div className="text-11 font-semibold text-muted">
                    {text("The activity popover", "La fenêtre d'activité")}
                </div>
                <ActivityLoadStrip words={{ t } as never} />
            </div>
        </>
    );
}

const Agents = [
    {
        name: "Claude Code",
        why: [
            text("Strong on a long task", "Solide sur une longue tâche"),
            text("Your plan covers it", "Votre abonnement le couvre"),
        ],
    },
    { name: "Codex", why: [text("Cheap for small changes", "Économique pour de petits changements")] },
];

function Choose() {
    return (
        <SectionBlock icon={suiteIcon("help")} title={text("Help me choose", "Aidez-moi à choisir")}>
            <div className="mt-lib-agbody">
                <div className="mt-lib-pcards">
                    {Agents.map((agent) => (
                        <div key={agent.name} className="mt-lib-pcard" data-testid="library-choose-suggestion">
                            <div className="flex items-center gap-2 font-semibold text-primary">
                                <i className="mt-lib-pic" aria-hidden />
                                <span className="truncate">{agent.name}</span>
                            </div>
                            <ul className="mt-lib-aglist">
                                {agent.why.map((line) => (
                                    <li key={line}>{line}</li>
                                ))}
                            </ul>
                            <button type="button" className="mt-lib-btn cursor-pointer">
                                {text("Open its page", "Ouvrir sa page")}
                            </button>
                        </div>
                    ))}
                </div>
            </div>
        </SectionBlock>
    );
}

const BoardItems: BoardItem[] = [
    {
        key: "change-1",
        kind: "change",
        state: "open",
        by: "Ada",
        at: 0,
        why: text(
            "The tag step runs before the build, so a failed build leaves a tag.",
            "L'étape de tag passe avant la construction : une construction ratée laisse un tag."
        ),
        change: {
            op: "add",
            id: "tag-after-build",
            title: text("Tag after the build", "Tagger après la construction"),
            key: "k1",
        } as never,
    },
    {
        key: "flag-1",
        kind: "flag",
        state: "open",
        by: "Ada",
        at: 0,
        step: "public/tag",
        point: text("Who publishes the release notes?", "Qui publie les notes de version ?"),
        answer: text("The agent, after your approval", "L'agent, après votre accord"),
    },
];

function Board() {
    return (
        <SetupBlock title={text("What the agent proposes", "Ce que propose l'agent")} concept="agent">
            <BoardCards
                items={BoardItems}
                board={{ state: null, error: "", busy: "", publish: () => {}, decide: () => {}, copy: () => {} }}
            />
        </SetupBlock>
    );
}

export function NoFrameInFrameRestPreview() {
    return (
        <div className="df-tile-room flex flex-col gap-6 p-4" style={{ width }} data-testid="no-frame-rest-preview">
            {surface === "strips" ? (
                <Strips />
            ) : surface === "choose" ? (
                <Choose />
            ) : surface === "board" ? (
                <Board />
            ) : (
                <Callouts />
            )}
        </div>
    );
}
