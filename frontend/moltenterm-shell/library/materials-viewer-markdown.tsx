// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A Markdown material drawn in the materials viewer (FR-MAT-019 AC4), on this computer and from the file's own text.
// The file is data, whoever wrote it: raw HTML is never interpreted (it shows as the text written), an image is never
// loaded (it shows as its alt text) and a link shows its text and its address without being a click target, so the
// rendered file reaches nothing. react-markdown and remark-gfm are shared with the rest of the app and load on demand,
// with the first Markdown file the viewer draws (the viewer imports this module dynamically: build/on-demand-imports.test.ts).

import { ReactNode } from "react";
import ReactMarkdown, { Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// What a material's Markdown may draw; anything else gives way to its content (unwrapDisallowed).
export const MaterialMarkdownElements = [
    ...["p", "br", "strong", "em", "del", "code", "pre", "blockquote", "ul", "ol", "li", "hr"],
    ...["h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td", "a", "img"],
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

const MaterialMarkdownComponents: Components = {
    a: ({ href, children }) => {
        const label = textOf(children);
        const address = href ?? "";
        return (
            <span className="mt-vw-md-link" data-testid="material-md-link">
                {children}
                {address !== "" && address !== label ? <span className="mt-vw-md-href"> ({address})</span> : null}
            </span>
        );
    },
    img: ({ alt }) => (alt ? <span className="mt-vw-md-img">[{alt}]</span> : null),
};

type MdNode = { type: string; children?: MdNode[] };

function htmlAsText() {
    const walk = (node: MdNode) => {
        if (node.type === "html") {
            node.type = "text";
        }
        node.children?.forEach(walk);
    };
    return (tree: MdNode) => walk(tree);
}

export function MaterialMarkdown({ text }: { text: string }) {
    return (
        <ReactMarkdown
            remarkPlugins={[remarkGfm, htmlAsText]}
            allowedElements={MaterialMarkdownElements}
            unwrapDisallowed
            components={MaterialMarkdownComponents}
        >
            {text ?? ""}
        </ReactMarkdown>
    );
}
