// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A table of the agent's text, drawn (#3227): rows with room between them, and in a narrow conversation one card per row.
// conversation-table-layout.ts says what each cell holds. It stays a table for assistive technologies, whose roles are written
// because a card is no longer laid out as one, and a selection copies what the agent wrote, a tab between two cells.

import { createContext, Fragment, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { useT } from "../i18n/i18n";
import { StatusDot } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { rowDelay } from "./conversation-arrivals";
import { useConversationEnv } from "./conversation-env";
import { Raw } from "./conversation-link";
import { bareThing, type ThingKind } from "./conversation-links";
import { useConversationLinks } from "./conversation-links-env";
import { KeepProp, MarkProp, MarkStates, RefsProp, type TableNode } from "./conversation-table-layout";
import "./conversation-table.css";

// The text a table is in. latest: nothing was said after it, so what is in progress there still is, and its rows may be new.
export type TextPlace = { itemKey: string; latest: boolean };

export const TextPlaceContext = createContext<TextPlace>({ itemKey: "", latest: false });

const RowStartsContext = createContext<number[]>([]);

export const NumberProp = "data-mt-number";
export const KindProp = "data-mt-kind";

type PartProps = { node?: unknown; children?: ReactNode };

function startOf(node: unknown): number {
    return (node as TableNode)?.position?.start?.offset;
}

export function AgentTable({ node, children }: PartProps) {
    const starts = useMemo(
        () =>
            ((node as TableNode)?.children ?? [])
                .filter((part) => part.tagName === "tbody")
                .flatMap((part) => part.children ?? [])
                .filter((row) => row.tagName === "tr")
                .map(startOf),
        [node]
    );
    return (
        <RowStartsContext.Provider value={starts}>
            <div className="mt-conv-md-table">
                <table role="table">{children}</table>
            </div>
        </RowStartsContext.Provider>
    );
}

export function TableHead({ children }: PartProps) {
    return <thead role="rowgroup">{children}</thead>;
}

export function TableBody({ children }: PartProps) {
    return <tbody role="rowgroup">{children}</tbody>;
}

// Longer than a row takes to come in, on a slow computer too.
const ArrivedAfterMs = 1000;

export function TableRow({ node, children }: PartProps) {
    const { itemKey, latest } = useContext(TextPlaceContext);
    const { shown } = useConversationEnv();
    const starts = useContext(RowStartsContext);
    // Decided at the row's first draw alone, and let go once it is in: a view that is hidden and shown again, or a setting
    // turned back on, would play the animation of a row that still carries it.
    const [delay, setDelay] = useState<number>(() =>
        latest && shown != null ? rowDelay(starts, startOf(node), shown.lengthOf(itemKey)) : null
    );
    useEffect(() => {
        if (delay == null) {
            return;
        }
        const timer = setTimeout(() => setDelay(null), delay + ArrivedAfterMs);
        return () => clearTimeout(timer);
    }, [delay]);
    return (
        <tr
            role="row"
            data-arrives={delay == null ? undefined : ""}
            style={delay == null ? undefined : { animationDelay: `${delay}ms` }}
        >
            {children}
        </tr>
    );
}

function cellData(props: object) {
    return Object.fromEntries(Object.entries(props).filter(([name]) => name.startsWith("data-")));
}

// Between two cells of a card, which a selection would put on two lines.
function CellTab() {
    return (
        <span className="mt-conv-md-tab" aria-hidden>
            {"\t"}
        </span>
    );
}

export function TableHeading({ children, ...props }: PartProps) {
    return (
        <th role="columnheader" scope="col" {...cellData(props)}>
            {children}
        </th>
    );
}

export function TableCell({ children, ...props }: PartProps) {
    return (
        <td role="cell" {...cellData(props)}>
            <CellTab />
            {children}
        </td>
    );
}

// What is in progress is the dominoes, as every wait in the app: they fall in the last answer and stand still in the others.
function CellMark({ emoji, written }: { emoji: string; written: ReactNode }) {
    const t = useT();
    const { latest } = useContext(TextPlaceContext);
    const state = MarkStates[emoji];
    const label = t(`conversation.table.mark.${state}`);
    return (
        <span className="mt-conv-md-mark">
            <Raw text={written as string} />
            {state === "running" ? (
                <span
                    className="mt-conv-md-running"
                    role="img"
                    aria-label={label}
                    data-tip={label}
                    data-still={latest ? undefined : ""}
                >
                    <DominoLoader />
                </span>
            ) : (
                <StatusDot state={state} label={label} data-tip={label} />
            )}
        </span>
    );
}

// The brackets and the commas between links that stand on a line of their own: in the text for a selection alone.
function Punctuation({ text }: { text: string }) {
    const mark = text.trim();
    return (
        <>
            {/^\s/.test(text) ? " " : null}
            {mark === "" ? null : <Raw text={mark} />}
            {mark !== "" && /\s$/.test(text) ? " " : null}
        </>
    );
}

function CellLinks({ place, children }: { place: string; children: ReactNode }) {
    const { project } = useConversationLinks();
    const parts = (Array.isArray(children) ? children : [children]) as ReactNode[];
    // A number MoltenTerm does not know is no link: the brackets around it are the sentence's.
    const unknown = parts.some((part) => {
        const props = (part as { props?: Record<string, string> })?.props;
        const number = props?.[NumberProp];
        return number != null && bareThing(Number(number), props[KindProp] as ThingKind, project) == null;
    });
    if (unknown) {
        return <>{children}</>;
    }
    return (
        <span className="mt-conv-md-refs" data-place={place}>
            {parts.map((part, i) => (
                <Fragment key={i}>{typeof part === "string" ? <Punctuation text={part} /> : part}</Fragment>
            ))}
        </span>
    );
}

// The only spans there are in the agent's Markdown are the ones conversation-table-layout.ts puts there: raw HTML is text.
export function TableSpan({ children, ...rest }: PartProps) {
    const props = rest as Record<string, string>;
    if (props[MarkProp] != null) {
        return <CellMark emoji={props[MarkProp]} written={children} />;
    }
    if (props[RefsProp] != null) {
        return <CellLinks place={props[RefsProp]}>{children}</CellLinks>;
    }
    if (props[KeepProp] != null) {
        return <span className="mt-conv-md-keep">{children}</span>;
    }
    return <>{children}</>;
}
