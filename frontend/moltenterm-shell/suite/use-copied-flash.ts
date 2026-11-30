// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The "Copied" confirmation of a copy button (#2648): it shows for one moment after a copy, the same moment on every
// surface. Nothing here knows what is copied or where it goes: the surface copies, then calls flash(). Like the rest of
// the kit it imports nothing of the app, so another app of the suite takes it as it is.

import { useCallback, useEffect, useMemo, useState } from "react";

// How long the confirmation stays, for every copy button.
export const CopiedFlashMs = 1500;

// The flag and its timer, apart from React so a model can hold one too: flash() raises the flag, and it falls after
// CopiedFlashMs. A second flash() starts the moment over, so the last copy keeps its whole confirmation.
export class CopiedFlash {
    timer: ReturnType<typeof setTimeout> = null;
    onChange: (copied: boolean) => void;

    constructor(onChange: (copied: boolean) => void) {
        this.onChange = onChange;
    }

    flash(): void {
        this.clearTimer();
        this.onChange(true);
        this.timer = setTimeout(() => {
            this.timer = null;
            this.onChange(false);
        }, CopiedFlashMs);
    }

    clearTimer(): void {
        if (this.timer != null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }

    dispose(): void {
        this.clearTimer();
    }
}

// `const [copied, flashCopied] = useCopiedFlash();` then `flashCopied()` once the text is on the clipboard: `copied` is
// true for CopiedFlashMs. The timer ends with the component, so a late copy never sets a gone component's state.
export function useCopiedFlash(): [boolean, () => void] {
    const [copied, setCopied] = useState(false);
    const copiedFlash = useMemo(() => new CopiedFlash(setCopied), []);
    useEffect(() => () => copiedFlash.dispose(), [copiedFlash]);
    const flashCopied = useCallback(() => copiedFlash.flash(), [copiedFlash]);
    return [copied, flashCopied];
}
