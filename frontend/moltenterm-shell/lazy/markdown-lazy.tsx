// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Markdown renderers bring react-markdown, the remark and rehype plugins, highlight.js and parse5, about 1.1 MB of
// JS that every tab view parsed up front (NFR-PERF-003, bundle.initialJsMB, #2846). They load once for the window, with
// the first Markdown a surface draws, or earlier when a view that always draws it asks (the `before` of
// lazyViewComponent). The surface that mounts first waits for them; the next ones draw at once. The build fails if one
// of these packages reaches the entry again (entry-guard.ts).

import type * as WaveMarkdownModule from "@/app/element/markdown";
import { ComponentProps, useEffect, useState } from "react";
import type * as BrokkMarkdownModule from "../boss/brokk-markdown";

type MarkdownProps = ComponentProps<typeof WaveMarkdownModule.Markdown>;
type BrokkMarkdownProps = ComponentProps<typeof BrokkMarkdownModule.BrokkMarkdown>;

type Loader<T> = { loaded: () => T; load: () => Promise<T> };

// One load for the whole window; a failed one is forgotten, so the next surface that mounts tries again.
function makeLoader<T>(fetchRenderer: () => Promise<T>): Loader<T> {
    let loaded: T = null;
    let loading: Promise<T> = null;
    return {
        loaded: () => loaded,
        load: () => {
            loading ??= fetchRenderer().then(
                (renderer) => {
                    loaded = renderer;
                    return renderer;
                },
                (e) => {
                    loading = null;
                    throw e;
                }
            );
            return loading;
        },
    };
}

const WaveLoader = makeLoader(() => import("@/app/element/markdown").then((m) => m.Markdown));
const BrokkLoader = makeLoader(() => import("../boss/brokk-markdown").then((m) => m.BrokkMarkdown));

export const loadMarkdown = WaveLoader.load;
export const loadBrokkMarkdown = BrokkLoader.load;
export const loadedMarkdown = WaveLoader.loaded;
export const loadedBrokkMarkdown = BrokkLoader.loaded;

// null until the renderer is there: the first surface of the window waits for it, the next ones draw at once.
function useRenderer<T>(loader: Loader<T>): T {
    // A renderer is a function: the initial value and the update go through a function that returns it.
    const [renderer, setRenderer] = useState<T>(() => loader.loaded());
    useEffect(() => {
        if (renderer != null) {
            return;
        }
        let live = true;
        loader.load().then(
            (r) => {
                if (live) {
                    setRenderer(() => r);
                }
            },
            (e) => console.log("markdown: the renderer did not load", e)
        );
        return () => {
            live = false;
        };
    }, []);
    return renderer;
}

// Nothing until the renderer has loaded: a few milliseconds from the app's own files, and the views that always draw
// Markdown have it loaded by then.
export function Markdown(props: MarkdownProps) {
    const Renderer = useRenderer(WaveLoader);
    if (Renderer == null) {
        return null;
    }
    return <Renderer {...props} />;
}

// His answer shows as plain paragraphs while the renderer loads, so the words are there at once and the answer keeps
// its place; the first Markdown of the window turns them into the formatted answer.
export function BrokkMarkdown(props: BrokkMarkdownProps) {
    const Renderer = useRenderer(BrokkLoader);
    if (Renderer == null) {
        return (
            <>
                {(props.text ?? "")
                    .split(/\n{2,}/)
                    .filter((paragraph) => paragraph !== "")
                    .map((paragraph, i) => (
                        <p key={i}>{paragraph}</p>
                    ))}
            </>
        );
    }
    return <Renderer {...props} />;
}
