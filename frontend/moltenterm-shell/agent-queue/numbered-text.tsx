// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { Fragment } from "react";

// A count line ("2 at work · 5 waiting"): the numbers a notch brighter than the words, in whatever language the line is
// written. The line is the translation as it is, so the words and their order stay the language's.
export function NumberedText({ text }: { text: string }) {
    return (
        <>
            {(text ?? "").split(/(\d+)/).map((part, i) =>
                i % 2 === 1 ? (
                    <b key={i} className="font-medium text-secondary">
                        {part}
                    </b>
                ) : (
                    <Fragment key={i}>{part}</Fragment>
                )
            )}
        </>
    );
}
