// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What is left of the CI/CD workshop's first panels (FR-MC-025, formerly FR-MC-002): the CI remote and CD tabs became the
// History and the Builds and releases tabs (cicd-history.tsx, cicd-builds.tsx, #2699). The heading the Jobs tab and the adapter
// steps still draw until they are redesigned stays here; it goes with them.

export function BlockHeader({ title, hint }: { title: string; hint?: string }) {
    return (
        <h2 className="text-13 leading-5 font-semibold">
            {title}
            {hint ? <span className="ml-2 text-12 font-normal text-muted">{hint}</span> : null}
        </h2>
    );
}
