// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite kit's button (#2639): every variant in both sizes, at rest and disabled, then the icon buttons, then the buttons
// of a block whose accent is recoloured (a danger block must not recolour a call to action). ?theme=light shows the
// light theme.

import { Plus, Settings, Trash2, X } from "lucide-react";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { MoltenButton, type MoltenButtonVariant } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";
import { SectionBlock } from "../../moltenterm-shell/suite/suite";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const Variants: MoltenButtonVariant[] = ["primary", "warning", "destructive", "secondary", "ghost", "link"];

function Row({ variant }: { variant: MoltenButtonVariant }) {
    return (
        <div className="flex items-center gap-3" data-variant={variant}>
            <span className="w-24 text-11 text-muted">{variant}</span>
            <MoltenButton variant={variant}>Continue</MoltenButton>
            <MoltenButton variant={variant} disabled>
                Disabled
            </MoltenButton>
            <MoltenButton variant={variant} size="sm">
                Continue
            </MoltenButton>
            <MoltenButton variant={variant} size="sm" disabled>
                Disabled
            </MoltenButton>
            <MoltenButton variant={variant} className="inline-flex items-center gap-1.5">
                <Plus size={14} aria-hidden="true" />
                With an icon
            </MoltenButton>
        </div>
    );
}

export function MoltenButtonPreview() {
    return (
        <div className="df-tile-room flex w-[860px] max-w-full flex-col gap-6 py-4">
            <SectionBlock title="Variants" icon={Settings}>
                <div className="flex flex-col gap-3 p-4">
                    {Variants.map((variant) => (
                        <Row key={variant} variant={variant} />
                    ))}
                    <div className="flex items-center gap-3">
                        <span className="w-24 text-11 text-muted">accent tone</span>
                        <MoltenButton variant="ghost" tone="accent">
                            Go
                        </MoltenButton>
                        <MoltenButton variant="link" tone="accent">
                            Read more
                        </MoltenButton>
                    </div>
                    <div className="flex items-center gap-3">
                        <span className="w-24 text-11 text-muted">icon</span>
                        <MoltenButton variant="icon" aria-label="Close">
                            <X size={14} aria-hidden="true" />
                        </MoltenButton>
                        <MoltenButton variant="icon" size="sm" aria-label="Close">
                            <X size={12} aria-hidden="true" />
                        </MoltenButton>
                        <MoltenButton variant="icon" aria-label="Delete" disabled>
                            <Trash2 size={14} aria-hidden="true" />
                        </MoltenButton>
                    </div>
                </div>
            </SectionBlock>
            <SectionBlock title="Danger zone" icon={Trash2} tone="danger">
                <div className="flex items-center gap-3 p-4">
                    <MoltenButton variant="primary">Keep</MoltenButton>
                    <MoltenButton variant="destructive">Delete</MoltenButton>
                    <MoltenButton variant="secondary">Cancel</MoltenButton>
                </div>
            </SectionBlock>
        </div>
    );
}

export default MoltenButtonPreview;
