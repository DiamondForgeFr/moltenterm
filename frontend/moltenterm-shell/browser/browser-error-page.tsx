// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The error page drawn over a tab's webview when its page fails to load (FR-SHELL-051, DS-SHELL-092).

import { EmptyState } from "../empty-state";
import { useT } from "../i18n/i18n";
import { PaneOverlay } from "../suite/pane-overlay";
import { errorPageView, LoadError, LoadErrorClass } from "./browser-error";

const Icons: Record<LoadErrorClass, string> = {
    dns: "circle-question",
    refused: "plug-circle-xmark",
    timeout: "hourglass-end",
    tls: "shield-halved",
    offline: "wifi",
    other: "triangle-exclamation",
};

export function BrowserErrorPage({
    error,
    retrying,
    onRetry,
    onStartDevServer,
}: {
    error: LoadError;
    retrying: boolean;
    onRetry: () => void;
    onStartDevServer: () => void;
}) {
    const t = useT();
    const view = errorPageView(error);
    return (
        <PaneOverlay tone="page" level={1} className="molten-browser-error" data-errorclass={view.errorClass}>
            <EmptyState
                icon={Icons[view.errorClass]}
                title={view.title}
                hint={view.hint}
                primary={{
                    label: t("browser.error.retry"),
                    busyLabel: t("browser.error.retrying"),
                    busy: retrying,
                    onClick: () => onRetry(),
                }}
                secondary={
                    view.local
                        ? {
                              label: t("browser.error.startDevServer"),
                              title: t("browser.error.startDevServerTitle"),
                              onClick: () => onStartDevServer(),
                          }
                        : undefined
                }
                details={view.details}
                testId="browser-error-page"
            />
        </PaneOverlay>
    );
}
