// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's section blocks (#2611, #2625) on synthetic content: a bookmark popover's two blocks with their scope pill,
// a settings-like block with a footer, a block with tabs on its label and a block without a tile, so every form of the
// label on the line shows on one page. ?theme=light shows the light theme.

import { AppWindow, Bookmark, Hand, KeyRound, ListChecks, PackageCheck, Plus, Trash2, Workflow } from "lucide-react";
import { useState } from "react";
import "../../moltenterm-shell/browser/bookmarks.css";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";
import { GroupHeader } from "../../moltenterm-shell/suite/group-header";
import { BlockCount, BlockRows, CheckRow, DominoLoader, SectionBlock } from "../../moltenterm-shell/suite/suite";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const Places = [
    { id: "app", label: "The whole app", hint: "Everywhere in MoltenTerm" },
    { id: "ws", label: "Workspace · Example", hint: "In every tab of this workspace" },
    { id: "project", label: "Project · Example", hint: "Only with this project" },
];

const RowClass = "flex items-center gap-3 px-4 py-3";

function BookmarkPopoverSample() {
    const [checked, setChecked] = useState<Record<string, boolean>>({ project: true });
    const count = Object.values(checked).filter(Boolean).length;
    return (
        <div
            className="molten-bm-popover df-tile-room flex w-[26.25rem] flex-col gap-0 rounded-4 border border-border pt-0 pb-3"
            data-testid="sample-bookmark-popover"
        >
            <SectionBlock icon={Bookmark} title="Bookmark added">
                <BlockRows>
                    <div className={RowClass}>
                        <span className="flex-1 text-12 font-semibold">Name</span>
                        <span className="rounded-4 border border-border px-2 py-1 text-12">Example: recipe page</span>
                    </div>
                    <div className={RowClass}>
                        <span className="flex-1 text-12 font-semibold">Note for the agents</span>
                        <MoltenButton type="button" size="sm" className="molten-bm-small">
                            <Plus aria-hidden />
                            Add
                        </MoltenButton>
                    </div>
                </BlockRows>
            </SectionBlock>
            <SectionBlock icon={AppWindow} title="Where to put it">
                <BlockRows>
                    {Places.map((p) => (
                        <CheckRow
                            key={p.id}
                            checked={!!checked[p.id]}
                            onChange={(on) => setChecked({ ...checked, [p.id]: on })}
                            label={p.label}
                            description={p.hint}
                        />
                    ))}
                </BlockRows>
                <span className="molten-bm-scope">{count === 1 ? "1 place" : `${count} places`}</span>
            </SectionBlock>
            <div className="molten-bm-foot">
                <MoltenButton type="button" size="sm" className="molten-bm-small text-danger">
                    <Trash2 aria-hidden />
                    Remove everywhere
                </MoltenButton>
            </div>
        </div>
    );
}

function TabsSample() {
    const [selected, setSelected] = useState("v14");
    return (
        <SectionBlock
            aria-label="Tasks"
            icon={ListChecks}
            tabs={{
                label: "Tasks by milestone",
                panelId: "sample-tabs",
                tabs: [
                    { value: "v13", label: "v1.3.0" },
                    { value: "v14", label: "v1.4.0" },
                    { value: "v15", label: "v1.5.0" },
                ],
                selected,
                onSelect: setSelected,
                more: { label: "+2", onOpen: () => {} },
            }}
        >
            <BlockRows>
                <div className={RowClass}>#38 Receipt e-mail in the buyer's language</div>
                <div className={RowClass}>#41 Export the month's invoices</div>
            </BlockRows>
        </SectionBlock>
    );
}

function FooterSample() {
    return (
        <SectionBlock
            icon={KeyRound}
            title="Secrets"
            description="Keys the agents may use, kept in the system keychain."
            footer={
                <MoltenButton type="button" variant="primary" className="rounded-4 py-1">
                    Add a secret
                </MoltenButton>
            }
        >
            <BlockRows>
                <div className={RowClass}>EXAMPLE_API_KEY</div>
                <div className={RowClass}>SAMPLE_TOKEN</div>
            </BlockRows>
        </SectionBlock>
    );
}

function NoTileSample() {
    return (
        <SectionBlock title="Without a tile" description="Its chip keeps the place it has next to a tile.">
            <BlockRows>
                <div className={RowClass}>A row</div>
            </BlockRows>
        </SectionBlock>
    );
}

function FoldSample() {
    const [open, setOpen] = useState<Record<string, boolean>>({ needs: true, running: false, ready: true });
    const toggle = (key: string) => (next: boolean) => setOpen({ ...open, [key]: next });
    return (
        <>
            <SectionBlock
                icon={Hand}
                title="Needs you"
                count={<BlockCount>2</BlockCount>}
                summary="2 pull requests wait for you · oldest change 2 h ago · 1 draft"
                collapsible
                open={open.needs}
                onToggle={toggle("needs")}
                foldProps={{ "data-testid": "sample-fold-needs" }}
            >
                <GroupHeader form="band" title="Ada" count={1} />
                <BlockRows>
                    <div className={RowClass}>#412 Export notes as Markdown</div>
                </BlockRows>
                <GroupHeader form="band" title="Linus" count={1} />
                <BlockRows>
                    <div className={RowClass}>#407 Sync tags across devices</div>
                </BlockRows>
            </SectionBlock>
            <SectionBlock
                icon={Workflow}
                title="In progress"
                count={
                    <BlockCount>
                        1<DominoLoader />
                    </BlockCount>
                }
                summary="1 runs · CI on #420, 6 of 9 jobs"
                collapsible
                open={open.running}
                onToggle={toggle("running")}
                foldProps={{ "data-testid": "sample-fold-running" }}
            >
                <BlockRows>
                    <div className={RowClass}>#415 Faster search index</div>
                </BlockRows>
            </SectionBlock>
            <SectionBlock
                icon={PackageCheck}
                title="Ready to merge"
                count={<BlockCount>1</BlockCount>}
                summary="1 ready · CI green, nothing open · first in the merge order: #409"
                collapsible
                open={open.ready}
                onToggle={toggle("ready")}
                foldProps={{ "data-testid": "sample-fold-ready" }}
            >
                <BlockRows>
                    <div className={RowClass}>#403 Offline drafts</div>
                </BlockRows>
            </SectionBlock>
        </>
    );
}

export function SectionBlocksPreview() {
    return (
        <div className="flex flex-wrap items-start gap-10 p-6" data-testid="section-blocks-preview">
            <BookmarkPopoverSample />
            <div className="df-tile-room flex w-[30rem] flex-col">
                <TabsSample />
                <FooterSample />
                <NoTileSample />
            </div>
            <div className="df-tile-room flex w-[30rem] flex-col" data-testid="sample-fold">
                <FoldSample />
            </div>
        </div>
    );
}
