// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent's text in the conversation, as Markdown (FR-CONV-002, #3069): paragraphs, lists, emphasis, inline code and
// code blocks, quotes, headings drawn as strong lines, tables and rules. What the agent wrote is data, as Brokk's
// answers are (boss/brokk-markdown.tsx, the same recipe): raw HTML is never interpreted and shows as the text it is,
// only the elements below are drawn, an image shows as its text and is never loaded, and a link always shows its
// address. An http or https link is a click that opens the address in MoltenTerm's browser panel; any other address
// (javascript:, file:, a custom scheme) is text, never a click target. react-markdown and remark-gfm come with this
// module's chunk, never with the entry.

import { memo, ReactNode, useMemo } from "react";
import ReactMarkdown, { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { linkUrl, saysAddress } from "./conversation-model";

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
    return textOf((node as { props?: { children?: ReactNode } }).props?.children);
}

function Heading({ children }: { children?: ReactNode }) {
    return <p className="mt-conv-md-h">{children}</p>;
}

function Address({ address }: { address: string }) {
    return <span className="mt-conv-md-href"> ({address})</span>;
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
        table: ({ children }) => (
            <div className="mt-conv-md-table">
                <table>{children}</table>
            </div>
        ),
        // A task list's box is a mark of the text, never a control.
        input: ({ checked }) => <span aria-hidden>{checked ? "[x] " : "[ ] "}</span>,
        a: ({ href, children }) => {
            const label = textOf(children);
            const address = href ?? "";
            const url = onLink != null ? linkUrl(address) : "";
            // What opens is what shows. A text that is its own address says nothing more only when the address that
            // opens is that text: the address parser rewrites a number as a host (0x7f.1 opens 127.0.0.1), drops a
            // default port and turns a look-alike letter into its escaped host, and the one written would hide that.
            const shown = url !== "" ? url : address;
            const showAddress = shown !== "" && !saysAddress(label, shown);
            if (url === "") {
                return (
                    <span className="mt-conv-md-link" data-testid="conversation-link">
                        {children}
                        {showAddress ? <Address address={shown} /> : null}
                    </span>
                );
            }
            return (
                <a
                    className="mt-conv-md-link"
                    data-clickable=""
                    data-testid="conversation-link"
                    href={url}
                    rel="noreferrer noopener"
                    onClick={(e) => {
                        e.preventDefault();
                        onLink(url);
                    }}
                >
                    {children}
                    {showAddress ? <Address address={shown} /> : null}
                </a>
            );
        },
        img: ({ alt }) => (alt ? <span className="mt-conv-md-img">[{alt}]</span> : null),
    };
}

type MdNode = { type: string; children?: MdNode[] };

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

const RemarkPlugins = [remarkGfm, htmlAsText];

// react-markdown blanks an address it finds unsafe (javascript:, data:), which would hide it from the developer. Only
// the link above ever draws an address, and only linkUrl makes one a click target, so the address reaches it as written.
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
            allowedElements={AllowedElements}
            unwrapDisallowed
            urlTransform={AddressAsWritten}
            components={components}
        >
            {text ?? ""}
        </ReactMarkdown>
    );
});
