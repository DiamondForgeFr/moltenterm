// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The start page of a private or discreet panel (#2727), drawn over its empty page: what the mode keeps from MoltenTerm
// and what stays visible anyway, so no one thinks a private page hides more than it does. The browser's private
// windows say the same in a paragraph; here each side is a block of the suite.

import { Bookmark, Cookie, Download, Eye, EyeOff, History, KeyRound, Network, Power, Share2 } from "lucide-react";
import { useT } from "../i18n/i18n";
import { PageFill, PageFlow, PageHeader } from "../settings/settings-page";
import { PaneOverlay } from "../suite/pane-overlay";
import { SectionBlock, type SuiteIcon } from "../suite/suite";
import type { PrivateMode } from "./private-page";
import { PrivateModeIcon } from "./private-page-mark";

type Line = { icon: SuiteIcon; key: string };

const GoneLines: Line[] = [
    { icon: History, key: "browser.private.startGoneSaved" },
    { icon: Cookie, key: "browser.private.startGoneData" },
    { icon: KeyRound, key: "browser.private.startGoneSignIn" },
    { icon: Power, key: "browser.private.startGoneClose" },
];

const SeenLines: Line[] = [
    { icon: Download, key: "browser.private.startSeenDownloads" },
    { icon: Bookmark, key: "browser.private.startSeenBookmarks" },
    { icon: Network, key: "browser.private.startSeenNetwork" },
    { icon: Share2, key: "browser.private.startSeenAgents" },
];

function Lines({ lines }: { lines: Line[] }) {
    const t = useT();
    return (
        <ul className="flex flex-col gap-2 text-12 leading-5 text-secondary">
            {lines.map(({ icon: Icon, key }) => (
                <li key={key} className="flex items-start gap-2">
                    <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
                    <span className="min-w-0">{t(key)}</span>
                </li>
            ))}
        </ul>
    );
}

export function PrivateStartPage({ mode }: { mode: PrivateMode }) {
    const t = useT();
    return (
        <PaneOverlay
            tone="page"
            level={1}
            className="molten-browser-start molten-browser-private-start @container/page overflow-auto"
            data-testid="browser-private-start-page"
            data-mode={mode}
        >
            <PageFill width={2}>
                <PageHeader
                    title={t(mode === "discreet" ? "browser.private.titleDiscreet" : "browser.private.startTitle")}
                    description={t(
                        mode === "discreet" ? "browser.private.startBodyDiscreet" : "browser.private.startBody"
                    )}
                    icon={PrivateModeIcon(mode)}
                />
                <PageFlow columns={2}>
                    <SectionBlock title={t("browser.private.startGone")} icon={EyeOff}>
                        <Lines lines={GoneLines} />
                    </SectionBlock>
                    <SectionBlock title={t("browser.private.startSeen")} icon={Eye}>
                        <Lines lines={SeenLines} />
                    </SectionBlock>
                </PageFlow>
            </PageFill>
        </PaneOverlay>
    );
}
