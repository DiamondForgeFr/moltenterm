// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's hub in a window (FR-BOSS-009, #2002): the one BrokkHub of this view, wired to the window's own stores. The
// avatar, the scene and his panel read it; nothing else decides when he comes. It starts with the host that mounts the
// avatar (brokk-hub-host.tsx) and listens while that host is on screen, Brokk on or off (#2218).
//
// It is part of the bubble's up-front JavaScript: it imports nothing of the portrait.

import { ContextMenuModel } from "@/app/store/contextmenu";
import { getSettingsKeyAtom, globalStore } from "@/app/store/global";
import { modalsModel } from "@/app/store/modalmodel";
import { fireAndForget } from "@/util/util";
import { atom, Atom, PrimitiveAtom } from "jotai";
import { makeSeenViewAtom } from "../agent-seen";
import { AgentStates } from "../agent-state-store";
import { brainstormHolds } from "../brainstorm/brainstorm-hold";
import { ContextScope } from "../contexts/context-scope";
import { hiddenEventKeys } from "../contexts/context-scope-model";
import { DownloadsModel } from "../downloads/downloads-store";
import { dropLegacy, readLegacy } from "../legacy-storage";
import { modalIsOpen } from "../modal-open";
import { MoltentermNotifications } from "../notifications-store";
import { sidebarDragAtom } from "../sidebar/sidebar-drag";
import { SidebarModel } from "../sidebar/sidebar-store";
import { TopFieldModel } from "../sidebar/top-field-store";
import { NothingInView } from "../source-in-view";
import { releaseAvailableKey, ReleaseUpdateModel } from "../update/release-update-store";
import { GoldUpdateModel, updateAvailableKey } from "../update/update-store";
import { PendingHandoffs } from "./boss-handoffs";
import { BossBubbleModel } from "./boss-store";
import { askUsageUse, UsageReadingsAtom, UsageUseAtom } from "./boss-usage";
import { FaceHoverIntent } from "./brokk-avatar-model";
import { SidebarPlace, sidebarPlaceOf } from "./brokk-edge-model";
import {
    closedDownloadIds,
    listedUpdateCard,
    openSecurityFixKeys,
    readUsageMemory,
    usageMemoryText,
} from "./brokk-extra-feeds";
import { BrokkHub } from "./brokk-hub";
import { AvatarBadge, avatarBadgeOf } from "./brokk-hub-feed";
import { feedBrokkHub } from "./brokk-hub-feed-store";
import { readUpdateSeen, readUsageSeen, UpdateSeenMetaKey, UsageSeenMetaKey } from "./brokk-marks";
import { BrokkMarks, pageWrites } from "./brokk-marks-store";
import { openDoneBlocks } from "./brokk-notes-model";
import { choicesOf, UsageContext } from "./brokk-usage-model";
import { VisitSettings, visitSettingsOf } from "./brokk-visit-events";
import { EmptyShared, readShared, sharedText, VisitShareKey } from "./brokk-visit-share";
import { brokkPromptBusy, brokkWaiting, brokkWorking } from "./brokk-watch";

// Where earlier versions kept the plan usage seen (#2223), read once and dropped (#2391).
export const LegacyUsageSeenKey = "moltenterm:brokk-usage-seen";

// The providers seen that an earlier version kept in the page's local storage join the shared ones, once.
function adoptLegacyUsageSeen(marks: BrokkMarks): void {
    const raw = readLegacy(LegacyUsageSeenKey);
    if (raw == null) {
        return;
    }
    dropLegacy([LegacyUsageSeenKey]);
    const legacy = readUsageMemory(raw);
    if (legacy.seen.size === 0) {
        return;
    }
    marks.update({
        [UsageSeenMetaKey]: (current) =>
            usageMemoryText({ seen: new Set([...readUsageMemory(readUsageSeen(current)).seen, ...legacy.seen]) }),
    });
}

function storage(): Storage {
    try {
        return globalThis.localStorage;
    } catch {
        return null;
    }
}

export class BrokkHubModel {
    private static instance: BrokkHubModel = null;

    // The block of Brokk's own session (FR-BOSS-009, AC15), once he has one: the ring around his avatar turns while it
    // works. brokk-session.ts sets it, on the first message and when it finds the session a restart left.
    sessionBlockAtom = atom(null) as PrimitiveAtom<string>;

    ownWorkingAtom: Atom<boolean>;
    // His session's agent waits for the developer on a prompt (#2155).
    ownWaitingAtom: Atom<boolean>;
    // His prompt is taken (his turn runs, or he waits for the developer): a message waiting for him goes once it is free.
    ownPromptBusyAtom: Atom<boolean>;
    settingsAtom: Atom<VisitSettings>;
    // Where the sidebar stands for Brokk (#2070): on screen (docked, or floating over the content), collapsed at the
    // window's edge with his face on it, or nowhere. With the sidebar turned off altogether (the tab bar is back), Brokk
    // hangs from the window's top edge instead.
    sidebarPlaceAtom: Atom<SidebarPlace>;
    sidebarOnScreenAtom: Atom<boolean>;
    sidebarEdgeAtom: Atom<boolean>;
    // The update on offer, as the key of its card while the Notifications panel lists it unread; "" for none (FR-BOSS-009,
    // AC11, #2213).
    updateOfferAtom: Atom<string>;
    // The downloads whose notification the developer settled or cleared (FR-BOSS-009, AC16), the same set while it holds.
    closedDownloadsAtom: Atom<ReadonlySet<string>>;
    // The notifications of a security fix MoltenTerm started or that needs the developer, still open (FR-REV-036 AC13).
    securityFixKeysAtom: Atom<string[]>;
    // The agents whose Done card the Notifications panel still lists (#2210), the same set while it holds.
    openDoneAtom: Atom<ReadonlySet<string>>;
    hub: BrokkHub;
    // The face's badge (#2223): the one count the avatar shows, his portrait's pose reads and the call follows.
    faceBadgeAtom: Atom<AvatarBadge>;
    // The hover of the title-bar face, which opens his group (FR-BOSS-009, AC53 to AC55, #2103): the face and the group
    // both tell it where the pointer is.
    faceHover: FaceHoverIntent;

    private constructor() {
        const agents = AgentStates.getInstance();
        const sidebar = SidebarModel.getInstance();
        const gold = GoldUpdateModel.getInstance();
        const release = ReleaseUpdateModel.getInstance();
        this.updateOfferAtom = atom((get) => {
            const goldOffer = get(gold.offerAtom);
            const releaseOffer = get(release.offerAtom);
            const cardKey =
                goldOffer != null
                    ? updateAvailableKey(goldOffer.buildId)
                    : releaseOffer != null
                      ? releaseAvailableKey(releaseOffer.tag)
                      : "";
            return listedUpdateCard(cardKey, get(MoltentermNotifications.getInstance().shownEntriesAtom));
        });
        let closedDownloads: ReadonlySet<string> = new Set();
        this.closedDownloadsAtom = atom((get) => {
            const next = closedDownloadIds(get(MoltentermNotifications.getInstance().entriesAtom));
            if (next.size === closedDownloads.size && [...next].every((id) => closedDownloads.has(id))) {
                return closedDownloads;
            }
            closedDownloads = next;
            return next;
        });
        let securityKeys: string[] = [];
        this.securityFixKeysAtom = atom((get) => {
            const next = openSecurityFixKeys(get(MoltentermNotifications.getInstance().entriesAtom));
            if (next.length === securityKeys.length && next.every((key, i) => key === securityKeys[i])) {
                return securityKeys;
            }
            securityKeys = next;
            return next;
        });
        let openDone: ReadonlySet<string> = new Set();
        this.openDoneAtom = atom((get) => {
            const next = openDoneBlocks(
                get(BossBubbleModel.getInstance().toHandleAtom),
                get(MoltentermNotifications.getInstance().shownEntriesAtom)
            );
            if (next.size === openDone.size && [...next].every((id) => openDone.has(id))) {
                return openDone;
            }
            openDone = next;
            return next;
        });
        // His session is in no list of agents (FR-BOSS-009, AC26): its state is kept apart, and only his face shows it.
        this.ownWorkingAtom = atom((get) => brokkWorking(get(agents.ownDataAtom), get(this.sessionBlockAtom)));
        this.ownWaitingAtom = atom((get) => brokkWaiting(get(agents.ownDataAtom), get(this.sessionBlockAtom)));
        this.ownPromptBusyAtom = atom((get) => brokkPromptBusy(get(agents.ownDataAtom), get(this.sessionBlockAtom)));
        this.settingsAtom = atom((get) => visitSettingsOf((key) => get(getSettingsKeyAtom(key as keyof SettingsType))));
        this.sidebarPlaceAtom = atom((get) =>
            sidebarPlaceOf(
                get(sidebar.enabledAtom),
                get(sidebar.hiddenAtom),
                get(sidebar.peekAtom),
                get(BossBubbleModel.getInstance().showAtom)
            )
        );
        this.sidebarOnScreenAtom = atom((get) => get(this.sidebarPlaceAtom) === "screen");
        this.sidebarEdgeAtom = atom((get) => get(this.sidebarPlaceAtom) === "edge");
        this.hub = new BrokkHub({
            now: () => Date.now(),
            setTimer: (run, ms) => setTimeout(run, ms),
            clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
            // The brainstorm mode holds his visits too (FR-BOSS-010 AC3): they come once it ends.
            overlayOpen: () =>
                brainstormHolds() ||
                ContextMenuModel.getInstance().session != null ||
                modalIsOpen() ||
                modalsModel.hasOpenModals() ||
                globalStore.get(BossBubbleModel.getInstance().cardOpenAtom),
            openPanel: (panel) => {
                const boss = BossBubbleModel.getInstance();
                if (panel == null) {
                    boss.openCard();
                    return;
                }
                boss.showPanel(panel);
            },
            readShared: () => readShared(storage()?.getItem(VisitShareKey), Date.now()),
            writeShared: (shared) => {
                try {
                    storage()?.setItem(VisitShareKey, sharedText(shared));
                } catch {
                    // A full or missing storage only means this view's marks stay in this view.
                }
            },
        });
        const hubCount = atom(this.hub.getView().badge) as PrimitiveAtom<number>;
        this.hub.subscribe(() => {
            const count = this.hub.getView().badge;
            if (globalStore.get(hubCount) !== count) {
                globalStore.set(hubCount, count);
            }
        });
        this.faceBadgeAtom = atom((get) =>
            avatarBadgeOf(get(BossBubbleModel.getInstance().toHandleAtom).items, get(hubCount), get(this.settingsAtom))
        );
        const boss = BossBubbleModel.getInstance();
        this.faceHover = new FaceHoverIntent({
            isOpen: () => globalStore.get(boss.cardOpenAtom),
            isPinned: () => globalStore.get(boss.cardPinnedAtom),
            canOpen: () =>
                ContextMenuModel.getInstance().session == null &&
                !modalIsOpen() &&
                !modalsModel.hasOpenModals() &&
                globalStore.get(sidebarDragAtom) == null,
            open: () => {
                this.hub.panelOpened();
                boss.openCard(undefined, { pinned: false });
            },
            close: () => boss.closeCard({ restoreFocus: false }),
            setTimer: (run, ms) => setTimeout(run, ms),
            clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
        });
    }

    static getInstance(): BrokkHubModel {
        if (BrokkHubModel.instance == null) {
            BrokkHubModel.instance = new BrokkHubModel();
        }
        return BrokkHubModel.instance;
    }

    // Listens to what feeds the hub, and to the other views through the storage. Returns the stop.
    start(): () => void {
        ContextScope.getInstance().start();
        const agents = AgentStates.getInstance();
        const handoffs = PendingHandoffs.getInstance();
        const boss = BossBubbleModel.getInstance();
        const loadedAtom = atom((get) => get(agents.loadedAtom) && get(handoffs.loadedAtom));
        // What the usage grid reads besides the readings: a provider it does not show never brings him (#2341).
        const usageContextAtom = atom(
            (get): UsageContext => ({
                use: get(UsageUseAtom),
                choices: choicesOf(
                    get(getSettingsKeyAtom("boss:usageshow")),
                    get(getSettingsKeyAtom("boss:usagehide"))
                ),
            })
        );
        fireAndForget(() => askUsageUse());
        const marks = BrokkMarks.getInstance();
        const stopMarks = marks.start();
        adoptLegacyUsageSeen(marks);
        // What this view shows: the hub holds back what is in it, and the pull request cards and the finished agents in it are seen (FR-BOSS-014).
        const inViewAtom = makeSeenViewAtom();
        const tellInView = () => boss.setInView(globalStore.get(inViewAtom));
        tellInView();
        const stopInView = globalStore.sub(inViewAtom, tellInView);
        // The hub is fed every context's agents and rows, and the keys of the events of other contexts only keep those out of
        // what it shows: an event that leaves the window's scope has not ended, and what was told of it is shared by every
        // view (FR-BOSS-009, #2476).
        const scope = ContextScope.getInstance();
        let hidden: string[] = [];
        const hiddenKeysAtom = atom((get) => {
            const next = hiddenEventKeys(
                get(boss.allToHandleAtom),
                get(agents.dataAtom),
                get(scope.factsAtom),
                get(scope.windowContextAtom)
            );
            hidden = next.length === hidden.length && next.every((key, i) => key === hidden[i]) ? hidden : next;
            return hidden;
        });
        const stopFeeds = feedBrokkHub(this.hub, {
            store: globalStore,
            agentsAtom: agents.dataAtom,
            agentsLoadedAtom: loadedAtom,
            toHandleAtom: boss.allToHandleAtom,
            hiddenKeysAtom,
            settingsAtom: this.settingsAtom,
            onAtom: boss.showAtom,
            sidebarOnScreenAtom: this.sidebarOnScreenAtom,
            sidebarEdgeAtom: this.sidebarEdgeAtom,
            searchOpenAtom: TopFieldModel.getInstance().openAtom,
            dragAtom: atom((get) => get(sidebarDragAtom) != null),
            cardOpenAtom: boss.cardOpenAtom,
            downloadsAtom: DownloadsModel.getInstance().itemsAtom,
            closedDownloadsAtom: this.closedDownloadsAtom,
            updateOfferAtom: this.updateOfferAtom,
            securityFixKeysAtom: this.securityFixKeysAtom,
            usageAtom: UsageReadingsAtom,
            usageContextAtom,
            // What he showed and when he was last opened are the same for every page (FR-BOSS-009, AC106, #2391).
            usageMemory: {
                read: () => readUsageMemory(readUsageSeen(marks.value(UsageSeenMetaKey))),
                write: (memory) => marks.write({ [UsageSeenMetaKey]: usageMemoryText(memory) }),
            },
            updateSeen: {
                read: () => readUpdateSeen(marks.value(UpdateSeenMetaKey)),
                write: (offer) => marks.write({ [UpdateSeenMetaKey]: offer }),
            },
            heardAtAtom: marks.heardAtAtom,
            sharedAtom: marks.metaAtom,
            writesShared: () => pageWrites(),
            inViewAtom,
            openDoneAtom: this.openDoneAtom,
        });
        const onStorage = (e: StorageEvent) => {
            if (e.key === VisitShareKey) {
                this.hub.sharedChanged(e.newValue == null ? EmptyShared : readShared(e.newValue, Date.now()));
            }
        };
        // A hidden page's timers are slowed: the page that shows again looks at once, with what every page shares.
        const onVisible = () => {
            if (document.visibilityState !== "visible") {
                return;
            }
            marks.refresh();
            this.hub.wake();
        };
        window.addEventListener("storage", onStorage);
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            window.removeEventListener("storage", onStorage);
            document.removeEventListener("visibilitychange", onVisible);
            stopFeeds();
            stopInView();
            boss.setInView(NothingInView);
            stopMarks();
        };
    }
}
