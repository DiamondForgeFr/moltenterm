// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What sits inside a framed surface, flat (#2753) on invented data: the merge queue and the merge report's message in the
// "Ready to merge" block, the message of a stopped queue in "Needs you", and the pointer of "In progress"; the banner of a
// running queue heads the panel, on its ground. ?form=card draws the queue and the messages as the cards they were
// inside a block (what the rule replaced), ?form=flat (the default) as rows of the block. ?dialog=batch shows the batch merge's
// confirmation and ?dialog=agent the agent choice, whose lists are flat in their dialog. ?lang=fr shows French, ?theme=light the light theme, ?w= the
// width of the frame (640 px by default).

import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import type { PendingChoice } from "../../moltenterm-shell/reviews/agent-choice";
import { AgentChoiceDialog } from "../../moltenterm-shell/reviews/agent-choice-dialog";
import { BatchBanner, BatchConfirmDialog, BatchPointer } from "../../moltenterm-shell/reviews/reviews-batch";
import type { BatchItem, BatchPlan, BatchRun } from "../../moltenterm-shell/reviews/reviews-batch-model";
import type { ReviewPr } from "../../moltenterm-shell/reviews/reviews-model";
import { MergeQueueBlock } from "../../moltenterm-shell/reviews/reviews-queue";
import type { MergeQueue } from "../../moltenterm-shell/reviews/reviews-queue-model";
import { MergeReportMessage } from "../../moltenterm-shell/reviews/reviews-report";
import { BlockCount, BlockRows, SectionBlock } from "../../moltenterm-shell/suite/suite";
import { suiteIcon } from "../../moltenterm-shell/suite/suite-icons";
import { installPreviewRpc } from "../mock/preview-rpc";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

installPreviewRpc("preview-no-frame-tab");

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
const inBlock = params.get("form") !== "card";
const Now = Date.now();

function pr(number: number, title: string): ReviewPr {
    return {
        number,
        title,
        tickettitle: title,
        url: `https://github.com/exemple/atelier/pull/${number}`,
        branch: `feature/${number}-work`,
        base: "develop",
        headoid: `h${number}`.padEnd(40, "0"),
        createdat: new Date(Now).toISOString(),
        updatedat: new Date(Now).toISOString(),
        merge: "clean",
        ci: { state: "success", success: 9, failure: 0, pending: 0, checks: [] },
        report: { state: "present" },
        unpublished: 0,
    } as ReviewPr;
}

const Prs = [
    pr(415, text("A faster search index", "Un index de recherche plus rapide")),
    pr(403, text("Offline drafts", "Brouillons hors ligne")),
    pr(412, text("Export the notes as Markdown", "Exporter les notes en Markdown")),
];

const Queue: MergeQueue = {
    usable: true,
    steps: [
        { number: 415, rank: 1, rebase: false, wait: false, rebaseAfter: [], before: [] },
        { number: 403, rank: 2, rebase: true, wait: false, rebaseAfter: [], before: [] },
        { number: 412, rank: 3, rebase: true, wait: true, rebaseAfter: [], before: [] },
    ],
    outside: [],
    cost: 2,
    listCost: 3,
    uptodate: "notrequired",
};

function item(number: number, extra: Partial<BatchItem> = {}): BatchItem {
    return {
        number,
        headref: `feature/${number}-work`,
        headoid: `h${number}`.padEnd(40, "0"),
        title: text("A change of the group", "Un changement du groupe"),
        method: "merge",
        source: "batch",
        state: "merged",
        ...extra,
    };
}

const Ended: BatchRun = {
    id: "ended",
    dir: "/atelier",
    repo: "exemple/atelier",
    base: "develop",
    method: "merge",
    state: "done",
    current: -1,
    ciruns: 1,
    agentname: "Claude Code",
    startedat: Now - 20 * 60_000,
    endedat: Now - 2 * 60_000,
    items: [item(415), item(412)],
};

const Running: BatchRun = {
    ...Ended,
    id: "running",
    state: "running",
    current: 1,
    endedat: undefined,
    items: [item(415), item(412, { state: "rebasing" }), item(403, { state: "queued" })],
};

const Pointer: BatchRun = { ...Ended, id: "pointer", dismissed: true, blockid: "ada" };

const AgentChoice = {
    kind: "rebase",
    number: 415,
    branch: "feature/415-index",
    base: "develop",
    agent: "Grace",
    agentid: "codex",
    agents: [
        { id: "codex", name: "Codex", installed: true },
        { id: "claude", name: "Claude Code", installed: true },
    ],
    answer: () => {},
} as unknown as PendingChoice;

const Plan: BatchPlan = {
    usable: true,
    cost: 1,
    uptodate: "notrequired",
    method: "merge",
    steps: [
        {
            pr: Prs[0],
            rank: 1,
            reason: text("Nothing before it shares its files", "Rien avant elle ne partage ses fichiers"),
            rebase: false,
        },
        {
            pr: Prs[1],
            rank: 2,
            reason: text("Rebased by its agent after #415", "Rebasée par son agent après #415"),
            rebase: true,
        },
        { pr: Prs[2], rank: 3, reason: "", rebase: true },
    ],
};

export function NoFrameInFramePreview() {
    const dialog = params.get("dialog");
    if (dialog === "agent") {
        return <AgentChoiceDialog pending={AgentChoice} />;
    }
    if (dialog === "batch") {
        return (
            <BatchConfirmDialog
                plan={Plan}
                dir="/atelier"
                repo="exemple/atelier"
                base="develop"
                onStart={async () => null}
                onCancel={() => {}}
            />
        );
    }
    const merged = (
        <MergeReportMessage
            report={{ merged: [415, 412], needs: [], drafts: [], read: 0, base: "develop", seq: 1 }}
            onHandOver={() => {}}
            onLater={() => {}}
            onClose={() => {}}
            onGoTo={() => {}}
        />
    );
    const stopped = (
        <MergeReportMessage
            report={{
                merged: [415],
                needs: [],
                drafts: [],
                read: 0,
                base: "develop",
                seq: 1,
                run: {
                    id: "stopped",
                    base: "develop",
                    group: true,
                    state: "done",
                    merged: [415],
                    left: [item(412, { state: "failed", reason: "conflict" })],
                    endedat: Now,
                },
            }}
            onHandOver={() => {}}
            onLater={() => {}}
            onClose={() => {}}
            onGoTo={() => {}}
        />
    );
    const queue = (
        <MergeQueueBlock
            queue={Queue}
            prs={Prs}
            base="develop"
            status={{ kind: "ready", text: "", title: "" }}
            hot={[]}
            canMerge
            free
            onStep={() => {}}
            onChoose={() => {}}
            onMerge={() => {}}
            inBlock={inBlock}
        />
    );
    return (
        <div className="df-tile-room flex flex-col gap-6 p-4" style={{ width }} data-testid="no-frame-in-frame-preview">
            <BatchBanner run={Running} />
            <SectionBlock
                icon={suiteIcon("release")}
                title={text("Ready to merge", "Prêtes à fusionner")}
                count={<BlockCount>3</BlockCount>}
                summary={text("3 ready, CI green, nothing open", "3 prêtes, CI verte, rien d'ouvert")}
            >
                {inBlock ? (
                    <BlockRows>
                        {merged}
                        {queue}
                    </BlockRows>
                ) : (
                    <>
                        {merged}
                        {queue}
                    </>
                )}
            </SectionBlock>
            <SectionBlock
                icon={suiteIcon("release")}
                title={text("Needs you", "À vous")}
                count={<BlockCount>1</BlockCount>}
                summary={text("The group merge stopped on a PR", "La fusion groupée s'est arrêtée sur une PR")}
            >
                {inBlock ? <BlockRows>{stopped}</BlockRows> : stopped}
            </SectionBlock>
            <SectionBlock
                icon={suiteIcon("ci")}
                title={text("In progress", "En cours")}
                count={<BlockCount>1</BlockCount>}
                summary={text("1 run", "1 exécution")}
            >
                <BlockRows>
                    <BatchPointer run={Pointer} />
                </BlockRows>
            </SectionBlock>
        </div>
    );
}
