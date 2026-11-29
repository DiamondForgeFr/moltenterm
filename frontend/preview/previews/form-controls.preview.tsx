// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's form controls (#2644) on synthetic content: the text field in its sizes and fills, the text area, the native
// select, the search field with its clear button, the switch (alone, with a label, as a row's track) and the segmented
// control (a radio group, the tabs of a panel, the small one, with a disabled segment). ?theme=light shows the light theme.

import { Boxes, FormInput, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import "../../moltenterm-shell/moltenterm-shell.css";
import { SegmentedControl, Switch, SwitchTrack } from "../../moltenterm-shell/suite/controls";
import { SearchField, SelectField, TextArea, TextField } from "../../moltenterm-shell/suite/fields";
import { BlockRows, SectionBlock } from "../../moltenterm-shell/suite/suite";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const RowClass = "flex items-center gap-3 px-4 py-3";
const RowLabel = "min-w-0 flex-1 text-12 font-medium";

function Fields() {
    const [search, setSearch] = useState("branch");
    return (
        <SectionBlock icon={FormInput} title="Fields">
            <BlockRows>
                <div className={RowClass}>
                    <span className={RowLabel}>Name</span>
                    <TextField aria-label="Name" defaultValue="Example workspace" className="w-56" />
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>Placeholder</span>
                    <TextField aria-label="Placeholder" placeholder="Not set" className="w-56" />
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>Command, in a form</span>
                    <TextField aria-label="Command" size="lg" mono defaultValue="claude --resume" className="w-56" />
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>Sunk, in the sidebar's forms</span>
                    <TextField aria-label="Sunk" fill="sunk" defaultValue="Example project" className="w-56" />
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>Notes</span>
                    <TextArea aria-label="Notes" rows={2} defaultValue={"First line\nSecond line"} className="w-56" />
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>Branch</span>
                    <SelectField aria-label="Branch" defaultValue="develop" className="w-56">
                        <option value="main">main</option>
                        <option value="develop">develop</option>
                    </SelectField>
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>Search</span>
                    <SearchField
                        aria-label="Search"
                        placeholder="Search"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        onClear={() => setSearch("")}
                        clearLabel="Clear the search"
                        className="w-56"
                    />
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>Disabled</span>
                    <TextField aria-label="Disabled" disabled defaultValue="Read only here" className="w-56" />
                </div>
            </BlockRows>
        </SectionBlock>
    );
}

function Switches() {
    const [a, setA] = useState(true);
    const [b, setB] = useState(false);
    const [c, setC] = useState(true);
    return (
        <SectionBlock icon={SlidersHorizontal} title="Switches">
            <BlockRows>
                <div className={RowClass}>
                    <span className={RowLabel}>Alone, in a row</span>
                    <Switch on={a} onChange={setA} aria-label="Alone" />
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>With its label</span>
                    <Switch on={b} onChange={setB} className="text-12 text-secondary">
                        Blur what is behind
                    </Switch>
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>Disabled</span>
                    <Switch on={false} onChange={() => {}} disabled aria-label="Disabled" />
                </div>
                <button
                    type="button"
                    role="switch"
                    aria-checked={c}
                    onClick={() => setC(!c)}
                    className={`${RowClass} w-full cursor-pointer text-left`}
                >
                    <span className={RowLabel}>The row is the switch</span>
                    <SwitchTrack on={c} />
                </button>
            </BlockRows>
        </SectionBlock>
    );
}

function Segments() {
    const [delivery, setDelivery] = useState("quiet");
    const [tab, setTab] = useState("local");
    const [days, setDays] = useState("30");
    const [size, setSize] = useState("m");
    return (
        <SectionBlock icon={Boxes} title="Segments">
            <BlockRows>
                <div className={RowClass}>
                    <span className={RowLabel}>A radio group</span>
                    <SegmentedControl
                        label="Delivery"
                        segments={[
                            { value: "notify", label: "Notify" },
                            { value: "quiet", label: "Quiet" },
                            { value: "off", label: "Off" },
                        ]}
                        selected={delivery}
                        onSelect={setDelivery}
                    />
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>The tabs of a panel</span>
                    <SegmentedControl
                        variant="tabs"
                        label="Pipeline"
                        segments={[
                            { value: "local", label: "Local CI" },
                            { value: "remote", label: "Remote CI" },
                            { value: "cd", label: "CD" },
                        ]}
                        selected={tab}
                        onSelect={setTab}
                    />
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>Small, with digits</span>
                    <SegmentedControl
                        label="Window"
                        size="sm"
                        numeric
                        segments={[
                            { value: "7", label: "7d" },
                            { value: "30", label: "30d" },
                            { value: "90", label: "90d" },
                        ]}
                        selected={days}
                        onSelect={setDays}
                    />
                </div>
                <div className={RowClass}>
                    <span className={RowLabel}>A disabled segment</span>
                    <SegmentedControl
                        label="Size"
                        segments={[
                            { value: "s", label: "Small" },
                            { value: "m", label: "Medium" },
                            { value: "l", label: "Large", disabled: true },
                        ]}
                        selected={size}
                        onSelect={setSize}
                    />
                </div>
            </BlockRows>
        </SectionBlock>
    );
}

export function FormControlsPreview() {
    return (
        <div className="df-tile-room flex w-[34rem] flex-col pb-6" data-testid="form-controls-preview">
            <Fields />
            <Switches />
            <Segments />
        </div>
    );
}
