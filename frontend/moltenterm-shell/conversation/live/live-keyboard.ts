// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent's live screen keeps the keyboard as long as it shows and the developer puts it nowhere else (FR-CONV-011, #3221).
// The page drops it without a word when the element that has it is hidden or taken out of the page, which a view drawn again
// does: the body has it then, and every key goes nowhere. It never takes the keyboard from an element, nor after a press
// elsewhere.

type KeyboardPage = Pick<Document, "addEventListener" | "removeEventListener" | "activeElement" | "body">;

export type KeyboardHost = {
    // The frame and the terminal it shows.
    holds: (target: Node) => boolean;
    take: () => void;
    after: (run: () => void) => void;
};

const Heard = ["focusin", "focusout", "pointerdown", "keydown"] as const;

export class LiveKeyboard {
    private held = false;
    private host: KeyboardHost = null;
    private page: KeyboardPage = null;

    // While the frame shows. What it held when the last one left is still its own, until the keyboard went elsewhere.
    watch(page: KeyboardPage, host: KeyboardHost): () => void {
        this.stop();
        this.page = page;
        this.host = host;
        Heard.forEach((name) => page.addEventListener(name, this.hear, true));
        this.held ||= page.activeElement != null && host.holds(page.activeElement);
        this.check();
        return () => {
            if (this.host !== host) {
                return;
            }
            this.host = null;
            if (!this.held) {
                this.stop();
            }
        };
    }

    // Gives the keyboard back to the screen when nothing has it.
    check() {
        const { page, host } = this;
        if (this.held && host != null && (page.activeElement == null || page.activeElement === page.body)) {
            host.take();
        }
    }

    private stop() {
        Heard.forEach((name) => this.page?.removeEventListener(name, this.hear, true));
        this.page = null;
    }

    private hear = (e: Event) => {
        if (e.type === "focusout") {
            this.host?.after(() => this.check());
            return;
        }
        if (e.type === "keydown") {
            this.check();
            return;
        }
        this.held = this.host?.holds(e.target as Node) === true;
        if (!this.held && this.host == null) {
            this.stop();
        }
    };
}
