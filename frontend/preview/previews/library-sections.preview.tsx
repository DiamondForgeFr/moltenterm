// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Library's blocks (#2641) on invented data: an agent's page (its status, what works, its links, Uninstall), drawn by
// the page's own blocks over the page's host, and the Features in test page. ?lang=fr shows French, ?theme=light the
// light theme.

import type { OnboardingAgent } from "../../moltenterm-onboarding/onboarding-agent-model";
import type { PourAgentCard } from "../../moltenterm-onboarding/onboarding-pour-agents";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { LinksBlock, StatusBlock, UninstallBlock, WorksBlock } from "../../moltenterm-shell/library/agents-section";
import { FeaturesInTestPage } from "../../moltenterm-shell/library/features-in-test-section";

import "../../moltenterm-shell/library/library.css";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const params = new URLSearchParams(globalThis.location?.search);
const language = params.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
if (params.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const Card: PourAgentCard = {
    id: "example-agent",
    name: "Example agent",
    command: "example-agent",
    ready: true,
    full: true,
    signedIn: true,
    account: "subscriptionOrKey",
    provider: "Example",
    install: [],
    plansPage: "https://example.test/pricing",
};

const Agent = {
    id: "example-agent",
    name: "Example agent",
    found: true,
    foundpath: "/usr/local/bin/example-agent",
    site: "https://example.test",
    docs: "https://example.test/docs",
    uninstall: {
        method: "native",
        command: "rm -f /usr/local/bin/example-agent",
        documented: true,
        removes: ["/usr/local/bin/example-agent"],
        config: ["~/.example-agent"],
        available: true,
    },
} as unknown as OnboardingAgent;

const Rows = [
    {
        id: "sample",
        labelKey: "featuresInTest.list",
        descriptionKey: "featuresInTest.note",
        channels: ["gold", "dev"],
        ticket: 1234,
        state: "on",
        on: true,
        locked: false,
    },
];

export function LibrarySectionsPreview() {
    return (
        <div className="flex flex-col gap-10 p-4" data-testid="library-sections-preview">
            <div className="mt-lib-agpage df-tile-room" style={{ width: 640 }} data-testid="library-agent-sample">
                <div className="flex items-center gap-3">
                    <div className="min-w-0">
                        <h2 className="text-15 font-semibold text-primary">{Card.name}</h2>
                        <code className="font-mono text-11 text-secondary">$ {Card.command}</code>
                    </div>
                </div>
                <div className="flex flex-col">
                    <StatusBlock card={Card} agent={Agent} />
                    <WorksBlock card={Card} />
                    <LinksBlock card={Card} agent={Agent} />
                    <UninstallBlock card={Card} agent={Agent} job={null} />
                </div>
            </div>
            <div style={{ width: 640 }} data-testid="library-features-sample">
                <FeaturesInTestPage
                    rows={Rows as never}
                    publicVersion={false}
                    bossName="Brokk"
                    onSwitch={() => {}}
                    onPublicVersion={() => {}}
                />
            </div>
        </div>
    );
}
