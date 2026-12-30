// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a restart asks names the options the agent was started with (#3041), and a line can break after a dash: "--" ends a
// line and "disallowedTools" starts the next. Each name stays whole here, with the punctuation that touches it, and is cut
// only when it is wider than the room it has.

// A name goes to the next plain space: the no-break space that French sets before a colon belongs to it.
const OptionName = /(?<![^ ])(-{1,2}[A-Za-z][^ ]*)/;

export function OptionNames({ text }: { text: string }) {
    return text.split(OptionName).map((part, i) =>
        i % 2 === 0 ? (
            part
        ) : (
            <span key={i} className="inline-block max-w-full wrap-anywhere" data-option-name="">
                {part}
            </span>
        )
    );
}
