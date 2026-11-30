// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// "Copy link" of a page panel (FR-SHELL-051, #1544): the address chip's button, the header's "⋯" and the chip's menu
// copy the page's address as the developer sees it and confirm in place, on the chip, with no toast.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { CopiedFlash } from "../suite/use-copied-flash";
import { addressOfPage } from "./browser-model";

export class LinkCopy {
    copiedAtom = atom(false) as PrimitiveAtom<boolean>;
    copiedFlash = new CopiedFlash((copied) => globalStore.set(this.copiedAtom, copied));

    // Resolves true when the text reached the clipboard; the confirmation shows only then.
    async copy(url: string, write: (text: string) => Promise<void> = (text) => navigator.clipboard.writeText(text)) {
        const address = addressOfPage(url);
        if (!address) {
            return false;
        }
        try {
            await write(address);
        } catch {
            return false;
        }
        this.copiedFlash.flash();
        return true;
    }

    dispose(): void {
        this.copiedFlash.dispose();
    }
}
