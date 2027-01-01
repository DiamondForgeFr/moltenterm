// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent's text in the conversation, as Markdown (FR-CONV-002, #3069): paragraphs, lists, emphasis, inline code and
// code blocks, quotes, headings drawn as strong lines, tables and rules. What the agent wrote is data, as Brokk's
// answers are (boss/brokk-markdown.tsx, the same recipe): raw HTML is never interpreted and shows as the text it is,
// only the elements below are drawn, an image shows as its text and is never loaded, and a link says what it opens
// (conversation-links.ts, FR-CONV-009): a pull request, a ticket, a file, a local page, or the site of its address. Any
// other address (javascript:, file:, a custom scheme) is text, never a click target. react-markdown and remark-gfm come with this
// module's chunk, never with the entry.

import { memo, ReactNode, useMemo } from "react";
import ReactMarkdown, { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { AgentLink, AgentNumber } from "./conversation-link";
import { bareNumbersIn, type ThingKind } from "./conversation-links";
import {
    AgentTable,
    KindProp,
    NumberProp,
    TableBody,
    TableCell,
    TableHead,
    TableHeading,
    TableRow,
    TableSpan,
} from "./conversation-table";
import { statesAsMarks, tablesLaidOut } from "./conversation-table-layout";

export const AllowedElements = [
    "p",
    "br",
    "strong",
    "em",
    "del",
    "code",
    "pre",
    "blockquote",
    "ul",
    "ol",
    "li",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
    "a",
    "img",
    "input",
    "span",
];

function textOf(node: ReactNode): string {
    if (node == null || typeof node === "boolean") {
        return "";
    }
    if (typeof node === "string" || typeof node === "number") {
        return String(node);
    }
    if (Array.isArray(node)) {
        return node.map(textOf).join("");
    }
    const { type, props } = node as { type?: unknown; props?: { children?: ReactNode; alt?: string } };
    // An image shows as its text, and a line break keeps two words apart: a link's text is what the developer reads.
    return type === "br" ? " " : (props?.alt ?? textOf(props?.children));
}

function Heading({ children }: { children?: ReactNode }) {
    return <p className="mt-conv-md-h">{children}</p>;
}

type OnLink = (url: string) => void;

function makeComponents(onLink: OnLink): Components {
    return {
        h1: Heading,
        h2: Heading,
        h3: Heading,
        h4: Heading,
        h5: Heading,
        h6: Heading,
        table: AgentTable,
        thead: TableHead,
        tbody: TableBody,
        tr: TableRow,
        th: TableHeading,
        td: TableCell,
        span: TableSpan,
        // A task list's box is a mark of the text, never a control.
        input: ({ checked }) => <span aria-hidden>{checked ? "[x] " : "[ ] "}</span>,
        a: ({ href, children, ...rest }) => {
            const label = textOf(children);
            // Only numbersAsMarks sets these: a link of the agent's Markdown carries an address and a title, nothing else.
            const { [NumberProp]: number, [KindProp]: kind } = rest as Record<string, string>;
            if (number != null) {
                return <AgentNumber text={label} number={Number(number)} kind={kind as ThingKind} onLink={onLink} />;
            }
            return (
                <AgentLink label={label} href={href ?? ""} onLink={onLink}>
                    {children}
                </AgentLink>
            );
        },
        img: ({ alt }) => (alt ? <span className="mt-conv-md-img">[{alt}]</span> : null),
    };
}

type MdNode = {
    type: string;
    value?: string;
    children?: MdNode[];
    data?: { hName: string; hProperties: Record<string, string> };
};

function numberNodes(text: string): MdNode[] {
    const nodes: MdNode[] = [];
    let at = 0;
    for (const bare of bareNumbersIn(text)) {
        if (bare.start > at) {
            nodes.push({ type: "text", value: text.slice(at, bare.start) });
        }
        const hProperties: Record<string, string> = { [NumberProp]: String(bare.number) };
        if (bare.kind != null) {
            hProperties[KindProp] = bare.kind;
        }
        nodes.push({
            type: "moltenNumber",
            data: { hName: "a", hProperties },
            children: [{ type: "text", value: text.slice(bare.start, bare.end) }],
        });
        at = bare.end;
    }
    if (nodes.length > 0 && at < text.length) {
        nodes.push({ type: "text", value: text.slice(at) });
    }
    return nodes;
}

// "#12" in the prose becomes a place for its mark. A link keeps its own form, and code and raw HTML are never read: they
// are no text nodes.
function numbersAsMarks() {
    const walk = (node: MdNode) => {
        if (node.children == null || node.type === "link" || node.type === "linkReference") {
            return;
        }
        node.children = node.children.flatMap((child) => {
            if (child.type !== "text") {
                walk(child);
                return [child];
            }
            const split = numberNodes(child.value);
            return split.length > 0 ? split : [child];
        });
    };
    return (tree: MdNode) => walk(tree);
}

// Raw HTML in the agent's text shows as the text it is, never as markup.
function htmlAsText() {
    const walk = (node: MdNode) => {
        if (node.type === "html") {
            node.type = "text";
        }
        node.children?.forEach(walk);
    };
    return (tree: MdNode) => walk(tree);
}

// The numbers first: raw HTML is not text yet then, so a number in it stays what the agent wrote.
const RemarkPlugins = [remarkGfm, numbersAsMarks, statesAsMarks, htmlAsText];
const RehypePlugins = [tablesLaidOut];

// react-markdown blanks an address it finds unsafe (javascript:, data:), which would hide it from the developer. Only
// AgentLink ever draws an address, and only decideLink makes one a click target, so the address reaches it as written.
const AddressAsWritten = (url: string) => url;

export const ConversationMarkdown = memo(function ConversationMarkdown({
    text,
    onLink,
}: {
    text: string;
    // Opens an http or https address. Without it, no link is a click target.
    onLink?: OnLink;
}) {
    const components = useMemo(() => makeComponents(onLink), [onLink]);
    return (
        <ReactMarkdown
            remarkPlugins={RemarkPlugins}
            rehypePlugins={RehypePlugins}
            allowedElements={AllowedElements}
            unwrapDisallowed
            urlTransform={AddressAsWritten}
            components={components}
        >
            {text ?? ""}
        </ReactMarkdown>
    );
});
