// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation of an agent's session (FR-CONV-002, #3069): what the developer said, what the agent answered and what
// it did, from the session's transcript, read-only. A reason stands where no conversation can be shown, and the view is
// never an empty list. The list is virtualised, follows what arrives while the developer is at its end, and leaves them
// where they are once they scrolled up. Nothing here sends, answers or types into the terminal.

import { cn } from "@/util/util";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
    Bot,
    CircleHelp,
    CircleSlash,
    FileText,
    Globe,
    Image as ImageIcon,
    Pencil,
    Search,
    SquareTerminal,
    Wrench,
    type LucideIcon,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef } from "react";
import { EmptyState } from "../empty-state";
import { useT } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { Tag } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import {
    anchorAt,
    firstEndingAfter,
    placeRows,
    ScrollAnchor,
    ScrollMemory,
    scrollTopOf,
    sizesOf,
} from "./conversation-kept";
import { ConversationMarkdown } from "./conversation-markdown";
import {
    ConversationRow,
    ConversationRowKind,
    conversationRows,
    ConversationState,
    ConvFamily,
    ConvItem,
    isNearEnd,
    ToolState,
} from "./conversation-model";
import "./conversation.css";

const EstimatedRowPx = 72;
const OverscanRows = 8;

const FamilyIcons: Record<ConvFamily, LucideIcon> = {
    read: FileText,
    edit: Pencil,
    command: SquareTerminal,
    search: Search,
    web: Globe,
    agent: Bot,
    question: CircleHelp,
    other: Wrench,
};

type OnLink = (url: string) => void;

function CutNote() {
    const t = useT();
    return <div className="mt-conv-cut">{t("conversation.cut")}</div>;
}

function ToolRow({ item, state }: { item: ConvItem; state: ToolState }) {
    const t = useT();
    const call = item.tool;
    if (call == null) {
        return null;
    }
    const Icon = FamilyIcons[call.family] ?? Wrench;
    const label = call.family === "other" ? call.name : t(`conversation.tool.${call.family}`);
    const hasDiff = (call.added ?? 0) > 0 || (call.removed ?? 0) > 0;
    return (
        <div className="mt-conv-tool" data-family={call.family} data-state={state} data-testid="conversation-tool">
            <Icon className="mt-conv-tool-icon" aria-hidden />
            <span className="mt-conv-tool-name">{label}</span>
            {call.target ? (
                <span className="mt-conv-tool-target" data-tip={call.target}>
                    {call.target}
                </span>
            ) : null}
            {hasDiff ? (
                <span className="mt-conv-tool-diff">
                    {call.added > 0 ? <span className="mt-conv-tool-added">+{call.added}</span> : null}
                    {call.removed > 0 ? <span className="mt-conv-tool-removed">−{call.removed}</span> : null}
                </span>
            ) : null}
            <span className="mt-conv-tool-state">
                {call.toolarge ? <Tag>{t("conversation.tool.tooLarge")}</Tag> : null}
                {state === "failed" ? <Tag tone="danger">{t("conversation.tool.failed")}</Tag> : null}
                {state === "waiting" ? <Tag tone="warning">{t("conversation.tool.waiting")}</Tag> : null}
                {state === "pending" ? (
                    <>
                        <DominoLoader />
                        {t("conversation.tool.pending")}
                    </>
                ) : null}
            </span>
        </div>
    );
}

export const ConversationRowView = memo(function ConversationRowView({
    kind,
    item,
    tool,
    onLink,
}: {
    kind: ConversationRowKind;
    item?: ConvItem;
    tool?: ToolState;
    onLink?: OnLink;
}) {
    const t = useT();
    switch (kind) {
        case "user":
            return (
                <div className="mt-conv-me" role="article" aria-label={t("conversation.userMessage")}>
                    <div className="mt-conv-me-text" data-testid="conversation-user">
                        {item.text}
                    </div>
                    {item.cut ? <CutNote /> : null}
                </div>
            );
        case "queued":
            return (
                <div className="mt-conv-me" data-queued="" role="article" aria-label={t("conversation.queuedMessage")}>
                    <div className="mt-conv-me-text" data-testid="conversation-queued">
                        {item.text}
                    </div>
                    <Tag pattern="dashed">{t("conversation.queued")}</Tag>
                </div>
            );
        case "text":
            return (
                <div className="mt-conv-ai" role="article" aria-label={t("conversation.agentMessage")}>
                    <ConversationMarkdown text={item.text} onLink={onLink} />
                    {item.cut ? <CutNote /> : null}
                </div>
            );
        case "tool":
            return <ToolRow item={item} state={tool} />;
        case "compact":
            return (
                <div className="mt-conv-compact" role="separator" data-testid="conversation-compact">
                    {t("conversation.compact")}
                </div>
            );
        case "unknown":
            return (
                <div className="mt-conv-note" data-testid="conversation-unknown">
                    <SquareTerminal aria-hidden />
                    {(item.count ?? 1) > 1
                        ? t("conversation.unknownMany", { count: item.count })
                        : t("conversation.unknown")}
                </div>
            );
        case "image":
            return (
                <div className="mt-conv-note" data-testid="conversation-image">
                    <ImageIcon aria-hidden />
                    {(item.count ?? 1) > 1
                        ? t("conversation.imageMany", { count: item.count })
                        : t("conversation.image")}
                </div>
            );
        case "interrupted":
            return (
                <div className="mt-conv-note" data-testid="conversation-interrupted">
                    <CircleSlash aria-hidden />
                    {t("conversation.interrupted")}
                </div>
            );
        case "earlier":
            return (
                <div className="mt-conv-note" data-centered="" data-testid="conversation-earlier">
                    {t("conversation.earlier")}
                </div>
            );
        case "ended":
            return (
                <div className="mt-conv-note" data-centered="" data-testid="conversation-ended">
                    {t("conversation.ended")}
                </div>
            );
    }
    return null;
});

export type ListMemory = {
    // Where the list starts: the place the developer was at when it was last drawn.
    memory?: ScrollMemory;
    // Called as the developer scrolls, with the place they are at.
    onAnchor?: (anchor: ScrollAnchor) => void;
    // Called once the list goes away, with the height of every row it drew.
    onSizes?: (sizes: Record<string, number>) => void;
};

function ConversationList({
    rows,
    onLink,
    memory,
    onAnchor,
    onSizes,
}: { rows: ConversationRow[]; onLink?: OnLink } & ListMemory) {
    const t = useT();
    const scrollRef = useRef<HTMLDivElement>(null);
    // True while the developer is at the end of the list: what arrives then scrolls into view. Once they scroll up it
    // stays false, and nothing moves under them, until they come back to the end.
    const following = useRef(memory?.anchor?.following ?? true);
    const sizes = useRef(memory?.sizes ?? {});
    const rowsRef = useRef(rows);
    rowsRef.current = rows;
    // Computed once: the list opens where it was left, so that its first frame is the right one.
    const startAt = useRef<number>(undefined);
    if (startAt.current === undefined) {
        const placed = placeRows(
            rows.map((row) => row.key),
            sizes.current,
            EstimatedRowPx
        );
        startAt.current = scrollTopOf(memory?.anchor, placed);
        if (startAt.current != null) {
            following.current = false;
        }
    }
    const virtualizer = useVirtualizer({
        count: rows.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: (index) => sizes.current[rows[index].key] ?? EstimatedRowPx,
        overscan: OverscanRows,
        getItemKey: (index) => rows[index].key,
        initialOffset: startAt.current ?? 0,
    });
    const total = virtualizer.getTotalSize();
    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (el != null && startAt.current != null) {
            el.scrollTop = startAt.current;
        }
        // The focus a switch gave the conversation waited for the list: it goes to it now, for the keys that scroll.
        const holder = el?.closest<HTMLElement>("[data-conv-focus]");
        if (el != null && holder != null && document.activeElement === holder) {
            el.focus({ preventScroll: true });
        }
    }, []);
    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (el != null && following.current) {
            el.scrollTop = el.scrollHeight;
        }
    }, [total, rows.length]);
    useEffect(
        () => () => {
            const drawn = virtualizer.measurementsCache.flatMap((m) => {
                const row = rowsRef.current[m.index];
                return row == null ? [] : [{ key: row.key, start: m.start, end: m.end }];
            });
            onSizes?.(sizesOf(drawn));
        },
        []
    );
    const onScroll = () => {
        const el = scrollRef.current;
        if (el == null) {
            return;
        }
        following.current = isNearEnd(el.scrollHeight, el.scrollTop, el.clientHeight);
        if (onAnchor == null) {
            return;
        }
        const measured = virtualizer.measurementsCache;
        const top = measured[firstEndingAfter(measured, el.scrollTop)];
        const row = top == null ? null : rowsRef.current[top.index];
        onAnchor(
            anchorAt(
                row == null ? [] : [{ key: row.key, start: top.start, end: top.end }],
                el.scrollTop,
                following.current
            )
        );
    };
    return (
        <div
            ref={scrollRef}
            className="mt-conv-scroll"
            role="log"
            tabIndex={0}
            aria-label={t("conversation.list")}
            aria-live="off"
            onScroll={onScroll}
            data-testid="conversation-list"
        >
            <div className="mt-conv-col" style={{ height: total }}>
                {virtualizer.getVirtualItems().map((virtual) => {
                    const row = rows[virtual.index];
                    return (
                        <div
                            key={virtual.key}
                            ref={virtualizer.measureElement}
                            data-index={virtual.index}
                            data-kind={row.kind}
                            className="mt-conv-row"
                            style={{
                                position: "absolute",
                                top: 0,
                                left: 0,
                                width: "100%",
                                transform: `translateY(${virtual.start}px)`,
                            }}
                        >
                            <ConversationRowView kind={row.kind} item={row.item} tool={row.tool} onLink={onLink} />
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

export function ConversationView({
    state,
    onLink,
    className,
    memory,
    onAnchor,
    onSizes,
}: {
    state: ConversationState;
    // Opens an http or https address of the agent's text. Without it, no link is a click target.
    onLink?: OnLink;
    className?: string;
} & ListMemory) {
    const t = useT();
    const rows = conversationRows(state);
    let body: React.ReactNode;
    if (state.status === "loading") {
        body = <EmptyState loading icon="message" title={t("conversation.loading")} testId="conversation-loading" />;
    } else if (state.status === "reason") {
        body = (
            <EmptyState
                icon="message"
                title={t("conversation.reasonTitle")}
                hint={serverText(state.messagetext, state.message)}
                testId="conversation-reason"
            />
        );
    } else if (rows.length === 0) {
        body = (
            <EmptyState
                icon="message"
                title={t("conversation.noMessageTitle")}
                hint={t("conversation.noMessageHint")}
                testId="conversation-empty"
            />
        );
    } else {
        body = <ConversationList rows={rows} onLink={onLink} memory={memory} onAnchor={onAnchor} onSizes={onSizes} />;
    }
    return (
        <div className={cn("mt-conv", className)} data-testid="conversation" data-status={state.status}>
            {body}
        </div>
    );
}
