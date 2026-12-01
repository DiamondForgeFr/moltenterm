// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The mark of a private or discreet page (#2727): a Tag with its icon and its word, in the suite's own tones (a sunk
// label for private, a dashed edge for discreet), so the page is unmistakable in the toolbar, the 360 view and the
// sidebar without a colour of its own. The words and the hover text are the interface's, never the host.

import { EyeOff, HatGlasses } from "lucide-react";
import { useT } from "../i18n/i18n";
import { Tag } from "../suite/labels";
import type { SuiteIcon } from "../suite/suite";
import { ModeDiscreet, type PrivateMode } from "./private-page";

export function PrivateModeIcon(mode: PrivateMode): SuiteIcon {
    return mode === ModeDiscreet ? EyeOff : HatGlasses;
}

export function privateModeLabelKey(mode: PrivateMode): string {
    return mode === ModeDiscreet ? "browser.private.tagDiscreet" : "browser.private.tagPrivate";
}

export function privateModeTipKey(mode: PrivateMode): string {
    return mode === ModeDiscreet ? "browser.private.tipDiscreet" : "browser.private.tipPrivate";
}

export function PrivateModeTag({ mode, className }: { mode: PrivateMode; className?: string }) {
    const t = useT();
    const discreet = mode === ModeDiscreet;
    return (
        <Tag
            tone={discreet ? "neutral" : "sunk"}
            pattern={discreet ? "dashed" : "solid"}
            icon={PrivateModeIcon(mode)}
            className={className}
            data-tip={t(privateModeTipKey(mode))}
            data-testid="browser-private-tag"
            data-mode={mode}
        >
            {t(privateModeLabelKey(mode))}
        </Tag>
    );
}
