// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Preferences › Notifications (FR-SHELL-106): what each subject may tell. Its one home: the settings link of the
// Notifications tab of Brokk's panel and a row's "Don't tell me again…" open this section, the second one with its
// subject lit, instead of a second editor behind the panel (FR-MC-019 rules unchanged). Whether he comes for an event is
// the table of Preferences › Brokk (FR-BOSS-009, AC4).

import { globalStore } from "@/app/store/jotaiStore";
import { cn, fireAndForget } from "@/util/util";
import * as jotai from "jotai";
import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { useT } from "./i18n/i18n";
import { Delivery, DeliveryLabels, NotificationSubject, NotificationSubjects } from "./notification-rules";
import { MoltentermNotifications } from "./notifications-store";
import { openSettingsSection } from "./settings/settings-open";
import { PageCard, PageRowClass } from "./settings/settings-page";
import { SegmentedControl } from "./suite/controls";
import { suiteIcon } from "./suite/suite-icons";

const Deliveries: Delivery[] = ["notify", "quiet", "off"];

// The subject to light once the section shows, set by the bell before it opens Preferences.
export const NotificationSubjectHighlightAtom = jotai.atom(null) as jotai.PrimitiveAtom<NotificationSubject>;

const HighlightMs = 2400;

export function openNotificationSettings(subject?: NotificationSubject): void {
    globalStore.set(NotificationSubjectHighlightAtom, subject ?? null);
    fireAndForget(() => openSettingsSection("notifications"));
}

function DeliveryChoice({
    label,
    chosen,
    onChoose,
}: {
    label: string;
    chosen: Delivery;
    onChoose: (d: Delivery) => void;
}) {
    const t = useT();
    return (
        <SegmentedControl
            label={label}
            segments={Deliveries.map((delivery) => ({ value: delivery, label: t(DeliveryLabels[delivery]) }))}
            selected={chosen}
            onSelect={onChoose}
        />
    );
}

export function NotificationSubjectsCard() {
    const t = useT();
    const model = MoltentermNotifications.getInstance();
    const prefs = useAtomValue(model.prefsAtom, { store: globalStore });
    const highlight = useAtomValue(NotificationSubjectHighlightAtom, { store: globalStore });
    useEffect(() => {
        if (highlight == null) {
            return;
        }
        document
            .querySelector(`[data-notification-subject="${highlight}"]`)
            ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        const timer = setTimeout(() => globalStore.set(NotificationSubjectHighlightAtom, null), HighlightMs);
        return () => clearTimeout(timer);
    }, [highlight]);
    return (
        <PageCard
            title={t("notif.settings.subjectsTitle")}
            hint={t("notif.settings.intro")}
            icon={suiteIcon("notifications")}
            scope="app"
            glow={highlight != null}
        >
            <div data-testid="notification-settings">
                {NotificationSubjects.map((subject) => (
                    <div
                        key={subject.id}
                        data-notification-subject={subject.id}
                        className={cn(
                            PageRowClass,
                            "transition-colors duration-240 ease-mt",
                            highlight === subject.id && "bg-surface-2"
                        )}
                    >
                        <span className="min-w-0 flex-1 truncate text-12 font-medium text-primary">
                            {t(subject.labelKey)}
                        </span>
                        <DeliveryChoice
                            label={t(subject.labelKey)}
                            chosen={prefs[subject.id] ?? "notify"}
                            onChoose={(d) => model.setDelivery(subject.id, d)}
                        />
                    </div>
                ))}
                <div className="px-5 pb-3 text-11 text-muted">{t("notif.settings.footer")}</div>
            </div>
        </PageCard>
    );
}
