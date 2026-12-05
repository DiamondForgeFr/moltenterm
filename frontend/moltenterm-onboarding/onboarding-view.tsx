// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The first-run panel (FR-ONB-001, DS-ONB-001): a block that fills the first tab on a fresh install, or docks on the
// left of the tab when Getting started opens it again; it resizes like any pane and stays in place across a restart.
// Its page is the pour (FR-ONB-007, DS-ONB-007), full frame without a pane header; the record of the run lives in the
// client meta, written by wavesrv. The panel's model is in onboarding-view-model.ts, in the entry; this page loads with
// the first panel (#2846).

import { ErrorBoundary } from "@/app/element/errorboundary";
import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { BossBubbleModel } from "../moltenterm-shell/boss/boss-store";
import { useBrainstormAllowed } from "../moltenterm-shell/build/use-feature-on";
import { useLocale, useT } from "../moltenterm-shell/i18n/i18n";
import { workspaceShownName } from "../moltenterm-shell/workspace-default-name";
import { OnboardingBrokkFace } from "./onboarding-brokk-face";
import { defaultProjectsFolder } from "./onboarding-first-view-model";
import { OnboardingPour } from "./onboarding-pour";
import { AgentSignInModel } from "./onboarding-signin";
import { homeDir, type OnboardingViewModel } from "./onboarding-view-model";

function PourFailed({ error }: { error?: Error }) {
    const t = useT();
    return (
        <p className="p-6 text-13 text-danger">
            {t("onboarding.stepFailed", { error: error?.message ?? t("onboarding.unknownError") })}
        </p>
    );
}

export function FirstRunPanel({ model }: ViewComponentProps<OnboardingViewModel>) {
    const busy = useAtomValue(model.busyAtom);
    const error = useAtomValue(model.errorAtom);
    const agents = useAtomValue(model.agentsAtom);
    const agentsError = useAtomValue(model.agentsErrorAtom);
    const checking = useAtomValue(model.checkingAtom);
    const installs = useAtomValue(model.installsAtom);
    const signIns = useAtomValue(AgentSignInModel.getInstance().runsAtom);
    const candidates = useAtomValue(model.candidatesAtom);
    const scanning = useAtomValue(model.scanningAtom);
    const reduced = useAtomValue(atoms.prefersReducedMotionAtom);
    const ws = useAtomValue(atoms.workspace);
    const boss = BossBubbleModel.getInstance();
    const brokkName = useAtomValue(boss.nameAtom, { store: globalStore });
    const brokkOn = useAtomValue(boss.showAtom, { store: globalStore });
    // The same answer as his menu and the palette, redrawn when Features in test changes (FR-ONB-007 B-5).
    const brainstorm = useBrainstormAllowed();
    const locale = useLocale();
    const tr = useT();
    const home = homeDir();

    // Reading the login shell's PATH can take seconds on the first call: the detection starts with the first scene,
    // and the folder scan with it.
    useEffect(() => {
        fireAndForget(() => model.loadAgents());
        fireAndForget(() => model.loadCandidates());
    }, [model]);

    return (
        <div className="h-full w-full overflow-hidden font-[family-name:var(--mt-ui-font)]">
            <ErrorBoundary fallback={<PourFailed />}>
                <OnboardingPour
                    reduced={!!reduced}
                    busy={busy}
                    error={error}
                    agents={agents}
                    agentsError={agentsError}
                    checking={checking}
                    home={home}
                    projectsFolder={defaultProjectsFolder(home, locale)}
                    candidates={candidates}
                    scanning={scanning}
                    workspaceName={workspaceShownName(ws?.name, tr)}
                    onRecord={(record) => model.record(record)}
                    installs={installs}
                    onCheckAgain={() => fireAndForget(() => model.loadAgents(true))}
                    onInstall={(id) => fireAndForget(() => model.install(id))}
                    onAnswerInstall={(id, text) => fireAndForget(() => model.answerInstall(id, text))}
                    onCancelInstall={(id) => fireAndForget(() => model.cancelInstall(id))}
                    signIns={signIns}
                    onSignIn={(id) => fireAndForget(() => model.signIn(id))}
                    onSkip={() => fireAndForget(() => model.leave())}
                    onLeaveProject={(draft) => model.leaveProject(draft)}
                    onLaterProject={() => model.laterProject()}
                    onChooseFolder={(purpose, current) => model.chooseFolder(purpose, current)}
                    onStart={(plan) => fireAndForget(() => model.start(plan))}
                    brokk={{ name: brokkName, off: !brokkOn, brainstorm, face: <OnboardingBrokkFace /> }}
                />
            </ErrorBoundary>
        </div>
    );
}
