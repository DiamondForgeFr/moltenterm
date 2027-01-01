// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// One turn of the conversation (FR-CONV-002, #3069): the developer's message, what the agent says, each text whole at its place
// (#3220), the steps of its work between two texts, its plan, and what it leaves to the terminal. A turn is one row of the
// list, so that the list's heights are those of the turns, and it is drawn again only when its own items change.

import { CircleSlash, GitCompareArrows, SquareTerminal } from "lucide-react";
import { memo, useRef } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { Tag } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { BrokkMessage } from "./conversation-brokk";
import { answerText } from "./conversation-copy";
import { useConversationEnv } from "./conversation-env";
import { MessageText } from "./conversation-images";
import { ConvItem, ConvTurn } from "./conversation-model";
import { AgentText, CopyButton, CutNote } from "./conversation-parts";
import { RequestEntry } from "./conversation-request";
import { callsWait, LiveTime, WorkView } from "./conversation-step";
import {
    answerOf,
    Block,
    blockKeyOf,
    hasChanges,
    plannedTurn,
    reusePlan,
    TextBlock,
    turnLines,
    TurnPlan,
} from "./conversation-steps";
import { TurnSection } from "./conversation-steps-hold";
import { isBrokks, useRequestSaysWorking, useRequestsEnv, useRequestsOf } from "./request-context";

function UserMessage({ item }: { item: ConvItem }) {
    const t = useT();
    const queued = item.kind === "queued";
    const hasText = (item.text ?? "") !== "";
    return (
        <div
            className="mt-conv-me"
            data-queued={queued ? "" : undefined}
            role="article"
            aria-label={t(queued ? "conversation.queuedMessage" : "conversation.userMessage")}
        >
            {hasText || item.images?.length > 0 ? (
                <div className="mt-conv-me-text" data-testid={queued ? "conversation-queued" : "conversation-user"}>
                    <MessageText text={item.text} images={item.images} at={item.at} />
                </div>
            ) : null}
            {item.cut ? <CutNote /> : null}
            {queued ? (
                <span data-tip={t("conversation.queuedStop")} data-testid="conversation-queued-tag">
                    <Tag pattern="dashed">{t("conversation.queued")}</Tag>
                </span>
            ) : null}
            {hasText ? (
                <div className="mt-conv-tools" data-flow="">
                    <CopyButton
                        text={item.text}
                        label={t("conversation.copy.message")}
                        testId="conversation-copy-message"
                    />
                </div>
            ) : null}
        </div>
    );
}

// The developer's own words end the message, and wavesrv counts the place of an image from the start of the message.
function ownWords(item: ConvItem, rest: string): ConvItem {
    const lead = Math.max((item.text ?? "").length - rest.length, 0);
    return {
        ...item,
        text: rest,
        images: item.images?.map((image) => ({ ...image, pos: Math.max((image.pos ?? 0) - lead, 0) })),
    };
}

// The turn holds something of the agent's after this message.
function answeredAfter(turn: ConvTurn, item: ConvItem): boolean {
    const place = turn.items.findIndex((one) => one.key === item.key);
    return turn.items.slice(place + 1).some((one) => one.kind !== "user" && one.kind !== "queued");
}

// A message wavesrv says is a request is drawn as one (#3166), told by Brokk when MoltenTerm sent it (#2149); what the
// developer wrote after it, and any other message, is their bubble.
function MessageView({ item, turn, open }: { item: ConvItem; turn: ConvTurn; open: boolean }) {
    const found = useRequestsOf(item.key);
    const { brokk, cutTurn } = useRequestsEnv();
    if (found == null || item.kind !== "user") {
        return <UserMessage item={item} />;
    }
    const rest = found.rest ?? "";
    return (
        <>
            {found.requests.map((request) =>
                isBrokks(request, brokk) ? (
                    <BrokkMessage
                        key={request.id}
                        request={request}
                        message={item.text}
                        name={brokk}
                        since={item.at}
                        open={open}
                        answered={answeredAfter(turn, item)}
                        ended={turn.ended === true}
                        cut={turn.interrupted === true || cutTurn === turn.key}
                    />
                ) : (
                    <RequestEntry key={request.id} request={request} message={item.text} open={open} since={item.at} />
                )
            )}
            {rest !== "" || (item.images?.length ?? 0) > 0 ? <UserMessage item={ownWords(item, rest)} /> : null}
        </>
    );
}

function Note({ item }: { item: ConvItem }) {
    const t = useT();
    const { onShowTerminal } = useConversationEnv();
    if (item.kind === "compact" || item.kind === "clear") {
        return (
            <div className="mt-conv-compact" role="separator" data-testid={`conversation-${item.kind}`}>
                {t(item.kind === "clear" ? "conversation.clear" : "conversation.compact")}
            </div>
        );
    }
    return (
        <div className="mt-conv-note" data-testid="conversation-unknown">
            <SquareTerminal aria-hidden />
            <span>
                {(item.count ?? 1) > 1
                    ? t("conversation.unknownMany", { count: item.count })
                    : t("conversation.unknown")}
            </span>
            {onShowTerminal != null ? (
                <MoltenButton
                    type="button"
                    variant="link"
                    size="sm"
                    onClick={onShowTerminal}
                    data-testid="conversation-show-terminal"
                >
                    {t("conversation.goTerminal")}
                </MoltenButton>
            ) : null}
        </div>
    );
}

// What the agent says, the same while it works and once it is done.
function SaidView({ block, latest }: { block: TextBlock; latest: boolean }) {
    return (
        <div className="mt-conv-said" data-testid="conversation-said">
            {block.items.map((item) => (
                <AgentText key={item.key} item={item} latest={latest} />
            ))}
        </div>
    );
}

type BlockProps = {
    block: Block;
    // Of a message alone: its line says what became of it since, so it is drawn with each record of the turn.
    turn: ConvTurn;
    open: boolean;
    planWaits: boolean;
    last: boolean;
    // The last thing the agent said, in the last turn: a mark of what is in progress is still true there.
    latest: boolean;
};

function blockBody({ block, turn, open, planWaits, last, latest }: BlockProps) {
    switch (block.kind) {
        case "message":
            return <MessageView item={block.item} turn={turn} open={open} />;
        case "note":
            return <Note item={block.item} />;
        case "work":
            return block.source === "plan" ? (
                <WorkView block={block} open={open} listed={last} waits={planWaits} />
            ) : (
                <WorkView block={block} open={open} />
            );
        case "text":
            return <SaidView block={block} latest={latest} />;
    }
}

// A long turn holds hundreds of texts and groups, and each record that comes changes the last of them: the others are not
// drawn again.
const BlockView = memo(function BlockView(props: BlockProps) {
    return (
        <div className="mt-conv-block" data-kind={props.block.kind}>
            {blockBody(props)}
        </div>
    );
});

// Under the answer of a turn that is over: the whole answer in one gesture, and the changes it made for review, never a list
// of files in the answer itself.
function AnswerBar({ turn, blocks }: { turn: ConvTurn; blocks: Block[] }) {
    const t = useT();
    const { onReview } = useConversationEnv();
    const answer = answerOf(blocks);
    const changed = onReview != null && hasChanges(turn);
    if (answer == null && !changed) {
        return null;
    }
    const lines = turnLines(turn);
    return (
        <div className="mt-conv-answerbar" data-testid="conversation-answerbar">
            {answer != null ? (
                <CopyButton
                    text={() => answerText(answer.items.map((item) => item.text))}
                    label={t("conversation.copy.answer")}
                    testId="conversation-copy-answer"
                />
            ) : null}
            {changed ? (
                <MoltenButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="mt-conv-review"
                    onClick={() => onReview(turn)}
                    data-testid="conversation-review"
                >
                    <GitCompareArrows size={14} aria-hidden />
                    {t("conversation.changes.review")}
                    <span className="mt-conv-tool-diff">
                        {lines.added > 0 ? <span className="mt-conv-tool-added">+{lines.added}</span> : null}
                        {lines.removed > 0 ? <span className="mt-conv-tool-removed">−{lines.removed}</span> : null}
                    </span>
                </MoltenButton>
            ) : null}
        </div>
    );
}

// The agent works and nothing the turn holds says what it does yet: the place the answer will be written says it works.
function WorkingRow({ since }: { since?: number }) {
    const t = useT();
    return (
        <div className="mt-conv-working" data-testid="conversation-working">
            <DominoLoader className="mt-dominos-icon" />
            <span>{t("conversation.step.working")}</span>
            <LiveTime since={since} />
        </div>
    );
}

function useTurnPlan(turn: ConvTurn, open: boolean): TurnPlan {
    const held = useRef<{ turn: ConvTurn; open: boolean; plan: TurnPlan }>(null);
    if (held.current == null || held.current.turn !== turn || held.current.open !== open) {
        held.current = { turn, open, plan: reusePlan(plannedTurn(turn, open), held.current?.plan) };
    }
    return held.current.plan;
}

// waits: the agent waits for the developer. Claude Code writes the calls of a message only once they are answered, so a turn
// that waits on a question may hold nothing yet: its "Working" would contradict the agent's state (point 13 of the review of
// #3102).
// last: no turn comes after this one. Its plan stays listed when it ends, so that nothing moves, and folds once the
// conversation goes on.
export const TurnView = memo(function TurnView({
    turn,
    open,
    waits = false,
    last = true,
}: {
    turn: ConvTurn;
    open: boolean;
    waits?: boolean;
    last?: boolean;
}) {
    const t = useT();
    const plan = useTurnPlan(turn, open);
    const said = useRequestSaysWorking(turn);
    const planWaits = waits || (open && callsWait(plan.blocks));
    const lastSaid = last ? plan.blocks.filter((block) => block.kind === "text").pop() : null;
    return (
        <TurnSection open={open}>
            {plan.blocks.map((block) => (
                <BlockView
                    key={blockKeyOf(block)}
                    block={block}
                    turn={block.kind === "message" ? turn : null}
                    open={open}
                    planWaits={planWaits}
                    last={last}
                    latest={block === lastSaid}
                />
            ))}
            {plan.idle && !waits && !said ? (
                <div className="mt-conv-block" data-kind="working">
                    <WorkingRow since={turn.start} />
                </div>
            ) : null}
            {turn.interrupted ? (
                <div className="mt-conv-block" data-kind="note">
                    <div className="mt-conv-note" data-testid="conversation-interrupted">
                        <CircleSlash aria-hidden />
                        {t("conversation.interrupted")}
                    </div>
                </div>
            ) : null}
            {open ? null : <AnswerBar turn={turn} blocks={plan.blocks} />}
        </TurnSection>
    );
});

// The line for what the view reads no further than: the earlier messages, left to the terminal.
export function EarlierLine({ mode, onMore }: { mode: "more" | "loading" | "terminal"; onMore?: () => void }) {
    const t = useT();
    const { onShowTerminal } = useConversationEnv();
    if (mode === "terminal") {
        return (
            <div className="mt-conv-note" data-centered="" data-testid="conversation-earlier">
                {t("conversation.earlier")}
                {onShowTerminal != null ? (
                    <MoltenButton
                        type="button"
                        variant="link"
                        size="sm"
                        onClick={onShowTerminal}
                        data-testid="conversation-earlier-terminal"
                    >
                        {t("conversation.goTerminal")}
                    </MoltenButton>
                ) : null}
            </div>
        );
    }
    return (
        <div className="mt-conv-note" data-centered="" data-testid="conversation-earlier-more">
            {mode === "loading" ? (
                <>
                    <DominoLoader className="mt-dominos-icon" />
                    {t("conversation.earlierLoading")}
                </>
            ) : (
                <MoltenButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onMore}
                    data-testid="conversation-load-earlier"
                >
                    {t("conversation.earlierMore")}
                </MoltenButton>
            )}
        </div>
    );
}

export function EndedLine() {
    const t = useT();
    return (
        <div className="mt-conv-note" data-centered="" data-testid="conversation-ended">
            {t("conversation.ended")}
        </div>
    );
}
