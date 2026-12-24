// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Who has the keyboard when a card takes the message field's place (FR-CONV-003, #3070, AC-14). The field that had the keyboard
// when it left the screen hands it to the card, on the card's own element, never on a choice or a button: the developer who was
// typing goes on typing into nothing rather than into an answer, and the number or Escape they press next goes through the
// rule that waits for the keyboard to rest (composer-fresh.ts). A field that did not have the keyboard hands nothing: the card
// is reached by a click or a Tab. The hand-off counts for the change it came with only, so a card that appears later, for a field
// the developer had left already, takes nothing. Pure, so the rule is tested without a window.

export class FocusHandoff {
    private held = false;

    // The field is on screen: it has not left.
    fieldShown() {
        this.held = false;
    }

    // The field leaves the screen, with the keyboard or without it.
    fieldLeft(hadKeyboard: boolean) {
        this.held = hadKeyboard;
    }

    // Asked once the screen is drawn: does the card that is shown (or no card) take the keyboard now? The answer is yes once.
    cardTakes(cardShown: boolean): boolean {
        const held = this.held;
        this.held = false;
        return cardShown && held;
    }
}
