// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's tips (FR-SHELL-018, #2642) on synthetic content: every way an element says its words with data-tip, to hover
// and to focus with the keyboard, and the one tip that holds a link. The host is the one the preview server mounts at its
// root, as the app mounts it. ?theme=light shows the light theme.

import { Copy, RefreshCw, Trash2, X } from "lucide-react";
import { useState } from "react";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { StateMark } from "../../moltenterm-shell/state-mark";
import { SegmentedControl } from "../../moltenterm-shell/segmented-control";
import { SectionBlock, ToggleGroup } from "../../moltenterm-shell/suite/suite";
import { InteractiveTip, useInteractiveTip } from "../../moltenterm-shell/suite/tips";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const IconButton =
    "flex h-7 w-7 cursor-pointer items-center justify-center rounded-4 border border-border text-secondary hover:bg-hover hover:text-primary";

function LiveChip() {
    const tip = useInteractiveTip({ placement: "bottom-start" });
    return (
        <>
            <button
                ref={tip.setReference}
                type="button"
                className="rounded-4 border border-border px-2 py-0.5 text-11 text-secondary"
                data-testid="sample-live-chip"
                {...tip.getReferenceProps()}
            >
                Little tested
            </button>
            <InteractiveTip tip={tip} testId="sample-live-tip">
                <p>MoltenTerm has not been tried much with this agent yet. A rough edge is possible.</p>
                <a href="#report">Report a problem</a>
            </InteractiveTip>
        </>
    );
}

export default function TipsPreview() {
    const [form, setForm] = useState<"full" | "minimal">("full");
    const [look, setLook] = useState("a");
    const [tab, setTab] = useState("one");
    return (
        <div className="flex w-[640px] flex-col gap-6 pb-40 text-12 text-primary" data-testid="sample-tips">
            <section className="flex flex-col gap-2">
                <h3 className="m-0 text-12 font-semibold">An icon alone says what it does</h3>
                <div className="flex items-center gap-2">
                    <button type="button" className={IconButton} aria-label="Copy the path" data-tip="Copy the path" data-testid="sample-copy">
                        <Copy size={14} aria-hidden />
                    </button>
                    <button type="button" className={IconButton} aria-label="Refresh" data-tip="Refresh" data-testid="sample-refresh">
                        <RefreshCw size={14} aria-hidden />
                    </button>
                    <button
                        type="button"
                        className={IconButton}
                        aria-label="Clear the list"
                        data-tip="Clear the list"
                        disabled
                        data-testid="sample-disabled"
                    >
                        <Trash2 size={14} aria-hidden />
                    </button>
                    <button type="button" className={IconButton} aria-label="Close" data-tip="Close" data-testid="sample-close">
                        <X size={14} aria-hidden />
                    </button>
                </div>
            </section>

            <section className="flex flex-col gap-2">
                <h3 className="m-0 text-12 font-semibold">A text says more, or says what is cut</h3>
                <button
                    type="button"
                    className="molten-btn-secondary w-fit px-3 py-1 text-12"
                    data-tip="Open the run on GitHub, in the browser panel"
                    data-testid="sample-more"
                >
                    Open the run
                </button>
                <span
                    className="block w-[180px] truncate rounded-4 border border-border px-2 py-1"
                    data-tip="settings/search-index.ts: the settings' full-text index"
                    data-testid="sample-cut"
                >
                    settings/search-index.ts: the settings' full-text index
                </span>
                <span
                    className="block w-[420px] truncate rounded-4 border border-border px-2 py-1"
                    data-tip="Whole in its box: no tip, it would repeat the line"
                    data-testid="sample-whole"
                >
                    Whole in its box: no tip, it would repeat the line
                </span>
                <span
                    className="w-fit rounded-4 border border-border px-2 py-1"
                    data-tip={"Session used: 72 %\nResets in 1 h 48 min (at 15:20)"}
                    data-tip-accent="72 %"
                    data-tip-accent-colour="var(--color-warning)"
                    data-testid="sample-accent"
                >
                    Session 72 %
                </span>
                <div className="contents" data-tip="The whole row: three cells in a grid" data-testid="sample-contents">
                    <span className="w-fit rounded-4 border border-border px-2 py-1">cell one</span>
                    <span className="w-fit rounded-4 border border-border px-2 py-1">cell two</span>
                </div>
            </section>

            <section className="flex flex-col gap-2">
                <h3 className="m-0 text-12 font-semibold">The kit's controls</h3>
                <div className="flex flex-wrap items-center gap-4">
                    <SegmentedControl<"full" | "minimal">
                        label="Form"
                        selected={form}
                        segments={[
                            { value: "full", label: "Full", title: "Every row, with its legend" },
                            { value: "minimal", label: "Minimal", title: "The rows and nothing else" },
                        ]}
                        onSelect={setForm}
                    />
                    <ToggleGroup
                        label="Look"
                        selected={look}
                        options={[
                            { value: "a", label: "Paper", title: "A calm look, on paper" },
                            { value: "b", label: "Glass", title: "A clear look, on glass" },
                        ]}
                        onSelect={setLook}
                    />
                    <StateMark kind="running" label="Working" testId="sample-mark" />
                </div>
                <div className="df-tile-room">
                    <SectionBlock
                        title="A block with tabs"
                        tabs={{
                            label: "Views",
                            selected: tab,
                            onSelect: setTab,
                            tabs: [
                                { value: "one", label: "One", title: "The first view of the block" },
                                { value: "two", label: "Two", title: "The second view of the block" },
                            ],
                        }}
                    >
                        <div className="px-4 py-3">Content of the block</div>
                    </SectionBlock>
                </div>
            </section>

            <section className="flex flex-col gap-2">
                <h3 className="m-0 text-12 font-semibold">A tip that holds a link</h3>
                <div className="flex items-center gap-3">
                    <LiveChip />
                    <input
                        className="w-[180px] rounded-4 border border-border bg-transparent px-2 py-1"
                        defaultValue="a field with a tip"
                        aria-label="A field"
                        data-tip="A tip for the pointer: it stays shut while keys are typed"
                        data-testid="sample-field"
                    />
                </div>
            </section>

            <button
                type="button"
                className={`${IconButton} fixed top-14 left-1`}
                aria-label="At the top left corner"
                data-tip="At the top left corner: the tip shifts to stay in the window, below it"
                data-testid="sample-corner"
            >
                <Copy size={14} aria-hidden />
            </button>
        </div>
    );
}
