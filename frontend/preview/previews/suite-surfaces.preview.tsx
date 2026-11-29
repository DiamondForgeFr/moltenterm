// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's shared surfaces (#2646) on synthetic content: the popover card at its three elevations, the inline confirm
// in its tones and layouts, and the pane overlay in its three tones over a stand-in pane. ?theme=light shows the light
// theme.

import { TriangleAlert } from "lucide-react";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";
import { InlineConfirm } from "../../moltenterm-shell/suite/inline-confirm";
import { PaneOverlay } from "../../moltenterm-shell/suite/pane-overlay";
import { PopoverSurface } from "../../moltenterm-shell/suite/popover";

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

function StandInPane({ children }: { children: React.ReactNode }) {
    return (
        <div className="relative h-40 w-80 overflow-hidden rounded-6 border border-border bg-surface-1 p-3 text-12">
            <p className="text-primary">A pane with some content</p>
            <p className="text-secondary">The overlay covers it from edge to edge.</p>
            {children}
        </div>
    );
}

export function SuiteSurfacesPreview() {
    return (
        <div className="flex flex-col gap-6 bg-surface-0 p-6 text-primary" data-testid="suite-surfaces-preview">
            <Cell title="Popover, three elevations">
                <div className="flex gap-4">
                    {(["popover", "raised", "dialog"] as const).map((elevation) => (
                        <PopoverSurface key={elevation} portal={false} elevation={elevation} className="w-56 p-3 text-12">
                            <p className="text-primary">{elevation}</p>
                            <p className="text-secondary">A card at its anchor.</p>
                        </PopoverSurface>
                    ))}
                </div>
            </Cell>
            <Cell title="Inline confirm">
                <div className="flex w-[28rem] flex-col gap-3">
                    <InlineConfirm
                        label="Turn on?"
                        className="text-secondary"
                        actions={
                            <>
                                <MoltenButton type="button" variant="secondary" size="sm" className="text-12">
                                    Cancel
                                </MoltenButton>
                                <MoltenButton type="button" variant="primary" size="sm" className="text-12">
                                    Turn on
                                </MoltenButton>
                            </>
                        }
                    >
                        <span>Neutral stack: an agent will act without asking.</span>
                    </InlineConfirm>
                    <InlineConfirm
                        tone="warning"
                        layout="row"
                        label="Rerun?"
                        actions={
                            <>
                                <MoltenButton type="button" variant="secondary" size="sm" className="text-12">
                                    Cancel
                                </MoltenButton>
                                <MoltenButton type="button" variant="secondary" size="sm" className="text-12">
                                    Rerun
                                </MoltenButton>
                            </>
                        }
                    >
                        <span className="text-primary">Warning row: rerun this job?</span>
                    </InlineConfirm>
                    <InlineConfirm
                        tone="danger"
                        label="Delete?"
                        actions={
                            <>
                                <MoltenButton type="button" variant="secondary" size="sm" className="text-12">
                                    Cancel
                                </MoltenButton>
                                <MoltenButton type="button" variant="secondary" size="sm" className="text-12">
                                    Delete
                                </MoltenButton>
                            </>
                        }
                    >
                        <div className="text-12 text-primary">Danger stack: delete the branch and its worktree?</div>
                    </InlineConfirm>
                    <InlineConfirm
                        tone="warning"
                        label="Open?"
                        className="text-secondary"
                        actionsAlign="start"
                        lead={<TriangleAlert className="mt-0.5 h-3.5 w-3.5 text-warning" aria-hidden />}
                        actions={
                            <>
                                <MoltenButton type="button" variant="secondary" size="sm" className="text-12">
                                    Cancel
                                </MoltenButton>
                                <MoltenButton type="button" variant="secondary" size="sm" className="text-12">
                                    Open anyway
                                </MoltenButton>
                            </>
                        }
                    >
                        <div>
                            <div className="font-semibold text-primary">Warning with a lead mark</div>
                            <div>The file could harm this computer.</div>
                        </div>
                    </InlineConfirm>
                </div>
            </Cell>
            <Cell title="Pane overlay: page, dim, veil">
                <div className="flex gap-4">
                    <StandInPane>
                        <PaneOverlay tone="page" level={1}>
                            <p className="p-3 text-secondary">page</p>
                        </PaneOverlay>
                    </StandInPane>
                    <StandInPane>
                        <PaneOverlay tone="dim" level={10}>
                            <PopoverSurface portal={false} elevation="dialog" className="p-3">
                                dim, a card on it
                            </PopoverSurface>
                        </PaneOverlay>
                    </StandInPane>
                    <StandInPane>
                        <PaneOverlay tone="veil" level={10} />
                    </StandInPane>
                </div>
            </Cell>
        </div>
    );
}

export default SuiteSurfacesPreview;
