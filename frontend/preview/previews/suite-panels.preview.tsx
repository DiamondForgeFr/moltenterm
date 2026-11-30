// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's panel toolbar, group header and option tile (#2656) on synthetic content: the bars of a panel in their layouts,
// densities and tones, the head of a group of rows as a table line and as small capitals, and a set of tiles with one
// chosen. ?theme=light shows the light theme.

import { useState } from "react";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";
import { GroupHeader, GroupSwatch } from "../../moltenterm-shell/suite/group-header";
import { OptionTile } from "../../moltenterm-shell/suite/option-tile";
import { PanelToolbar } from "../../moltenterm-shell/suite/panel-toolbar";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

function Cell({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="flex flex-col gap-2">
            <h2 className="text-11 font-semibold tracking-wider text-muted uppercase">{title}</h2>
            {children}
        </section>
    );
}

function Panel({ children }: { children: React.ReactNode }) {
    return <div className="w-80 overflow-hidden rounded-6 border border-border bg-surface-1 text-12">{children}</div>;
}

const Glyphs = ["terminal", "code-branch", "folder", "globe", "gear", "bolt", "book-open", "flask"];

function Chip({ on, children }: { on?: boolean; children: React.ReactNode }) {
    return (
        <span
            className={`inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-11 ${on ? "bg-accent/35 text-primary" : "bg-white/[0.07] text-secondary"}`}
        >
            {children}
        </span>
    );
}

function Tiles() {
    const [chosen, setChosen] = useState("code-branch");
    return (
        <div className="flex flex-col gap-4">
            <div className="grid w-64 grid-cols-4 gap-1" role="radiogroup" aria-label="Symbol">
                {Glyphs.map((name) => (
                    <OptionTile
                        key={name}
                        selected={name === chosen}
                        aria-label={name}
                        className="h-8"
                        onClick={() => setChosen(name)}
                    >
                        <i className={`fa fa-solid fa-${name} text-icon-16`} aria-hidden />
                    </OptionTile>
                ))}
            </div>
            <div className="flex gap-1.5">
                {["#1", "#2", "#3"].map((name, i) => (
                    <OptionTile
                        key={name}
                        role="button"
                        face="line"
                        selected={i === 1}
                        className="h-10 w-10 shrink-0 text-primary"
                    >
                        {name}
                    </OptionTile>
                ))}
            </div>
            <div className="grid w-72 grid-cols-3 gap-2" role="listbox" aria-label="Favourites">
                {["Terminal", "Web", "Files"].map((name, i) => (
                    <OptionTile
                        key={name}
                        as="div"
                        role="option"
                        face="card"
                        selected={i === 0}
                        className="min-w-0 flex-col justify-start gap-1.5 px-2 pt-3 pb-2"
                    >
                        <i className={`fa fa-solid fa-${Glyphs[i]} text-15`} aria-hidden />
                        <span className="max-w-full truncate text-13">{name}</span>
                        <span className="font-mono text-11 text-muted">⌥⌘{i + 1}</span>
                    </OptionTile>
                ))}
            </div>
        </div>
    );
}

export function SuitePanelsPreview() {
    return (
        <div className="flex flex-col gap-6 bg-surface-0 p-6 text-primary" data-testid="suite-panels-preview">
            <Cell title="Panel toolbar, the layouts, densities and tones">
                <Panel>
                    <PanelToolbar tone="note" density="tight" size="meta" className="leading-4">
                        <i className="fa fa-solid fa-circle-info text-10 text-muted" aria-hidden />
                        <span className="min-w-0 truncate">A note: why this panel opened</span>
                    </PanelToolbar>
                    <PanelToolbar layout="chips" density="roomy" role="radiogroup" aria-label="Projects">
                        <Chip>All projects</Chip>
                        <Chip on>Desktop</Chip>
                        <Chip>Mobile</Chip>
                        <Chip>Web</Chip>
                        <Chip>Server</Chip>
                    </PanelToolbar>
                    <PanelToolbar layout="wrap" size="desc">
                        <span className="text-secondary">A status that wraps by words</span>
                        <span className="text-muted">pushed since round 2</span>
                    </PanelToolbar>
                    <PanelToolbar density="roomy">
                        <span className="text-12 text-secondary">3 projects</span>
                        <MoltenButton variant="icon" type="button" aria-label="Refresh" className="ml-auto">
                            <i className="fa fa-solid fa-rotate text-11" />
                        </MoltenButton>
                    </PanelToolbar>
                    <PanelToolbar tone="well" density="tight" size="meta" className="leading-4">
                        <b className="font-semibold text-secondary">v1.0.0-12</b>
                        <span className="text-muted tabular-nums">7</span>
                    </PanelToolbar>
                </Panel>
            </Cell>
            <Cell title="Group header, a line of a table and small capitals">
                <div className="flex w-[28rem] flex-col gap-3">
                    <GroupHeader
                        mark={<GroupSwatch color="#e0832a" />}
                        title="moltenterm"
                        count={4}
                        current="This workspace"
                    />
                    <GroupHeader
                        mark={<i className="fa fa-solid fa-link-slash text-11 text-warning" />}
                        title="Without a workspace"
                        count={3}
                        actions={
                            <MoltenButton
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="mr-1 ml-auto rounded-6 whitespace-nowrap text-danger"
                            >
                                End 3
                            </MoltenButton>
                        }
                    />
                    <GroupHeader form="label" title="Notulia" count={5} current="This workspace" />
                    <GroupHeader
                        form="label"
                        mark={<i className="fa fa-solid fa-link-slash text-11 text-warning" aria-hidden />}
                        title="Without a workspace"
                        count={2}
                    />
                </div>
            </Cell>
            <Cell title="Option tile, one chosen with the liseré">
                <Tiles />
            </Cell>
        </div>
    );
}

export default SuitePanelsPreview;
