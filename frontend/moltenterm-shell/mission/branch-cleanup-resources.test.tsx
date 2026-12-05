// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (importOriginal) => ({
    ...(await importOriginal<typeof import("react-dom")>()),
    createPortal: (node: React.ReactNode) => node,
}));
vi.mock("@/app/store/wos", () => ({ getWaveObjectAtom: vi.fn(), makeORef: vi.fn() }));
vi.mock("./mission-client", () => ({
    branchesAutoDelete: vi.fn(),
    branchesClean: vi.fn(),
    branchesCloseAndClean: vi.fn(),
    branchesDiscard: vi.fn(),
    branchesPlan: vi.fn(() => new Promise(() => {})),
    branchesTidy: vi.fn(),
}));
vi.mock("../sessions/sessions-store", async () => {
    const { atom } = await import("jotai");
    const dataAtom = atom(null);
    return { DurableSessions: { getInstance: () => ({ dataAtom }) } };
});
vi.mock("../review/review-panels", () => ({ showPanel: vi.fn() }));

import { I18nModel } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { branchReason, firstOfName, ResourceBranchesGroup, tidyResultLines } from "./branch-cleanup";
import { canDiscard, canTidy, ClosedBranchActions, ResourceBranchActions } from "./branch-cleanup-actions";
import type { BranchPlan } from "./mission-client";

const resource = (extra: Partial<BranchPlan> = {}): BranchPlan => ({
    name: "screenshots/pr-2389",
    remote: false,
    action: "keep",
    reason: "resources",
    resourcefor: [2389],
    resourcekind: "pr",
    resourcefiles: 2,
    resourcefolders: ["2389/"],
    head: "a".repeat(40),
    ...extra,
});

const closed = (extra: Partial<BranchPlan> = {}): BranchPlan => ({
    name: "feature/1184-view-states",
    remote: false,
    action: "keep",
    reason: "closed-pr",
    pr: 1200,
    closedat: "2026-05-04T10:00:00Z",
    commitcount: 2,
    commits: [
        { sha: "a1b2c3d", subject: "fix(#1184): a commit pushed after" },
        { sha: "e4f5a6b", subject: "feat(#1184): the view states" },
    ],
    outsidepr: 1,
    head: "b".repeat(40),
    ...extra,
});

// Renders a component and keeps its element tree, so the buttons' handlers can be pressed without a DOM.
function renderButtons<P>(Component: (props: P) => React.ReactElement, props: P) {
    let tree: React.ReactElement = null;
    function Probe() {
        tree = Component(props);
        return tree;
    }
    const html = renderToStaticMarkup(<Probe />);
    const buttons: React.ReactElement<any>[] = [];
    const walk = (node: any) => {
        if (node == null || typeof node !== "object") {
            return;
        }
        if (Array.isArray(node)) {
            node.forEach(walk);
            return;
        }
        if (node.type === MoltenButton) {
            buttons.push(node);
        }
        walk(node.props?.children);
        walk(node.props?.actions);
    };
    walk(tree);
    return { html, buttons };
}

describe("a resource branch in the list (#2606)", () => {
    it("names the pull request or the ticket it serves", () => {
        expect(branchReason(resource(), "develop")).toBe("images and mockups of pull request #2389");
        expect(branchReason(resource({ resourcekind: "ticket" }), "develop")).toBe(
            "images and mockups of ticket #2389"
        );
        expect(branchReason(resource({ resourcekind: undefined }), "develop")).toBe("images and mockups of #2389");
        expect(branchReason(resource({ resourcefor: [2511, 2583] }), "develop")).toBe(
            "images and mockups of #2511, #2583"
        );
        expect(branchReason(resource({ resourcefor: undefined, resourcekind: undefined }), "develop")).toBe(
            "images and mockups, but nothing names their ticket or pull request"
        );
        expect(branchReason({ name: "x", remote: false, action: "keep", reason: "resources" }, "develop")).toBe(
            "images and mockups of a pull request or a ticket"
        );
    });

    it("words it in French", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            expect(branchReason(resource(), "develop")).toBe("images et maquettes de la pull request #2389");
            expect(branchReason(resource({ resourcekind: "ticket" }), "develop")).toBe(
                "images et maquettes du ticket #2389"
            );
            expect(branchReason(resource({ resourcefor: [2511, 2583] }), "develop")).toBe(
                "images et maquettes de #2511, #2583"
            );
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });

    it("is moved only when its files have a folder to go to", () => {
        expect(canTidy(resource())).toBe(true);
        expect(canTidy(resource({ resourcefolders: undefined }))).toBe(false);
        expect(canTidy(closed())).toBe(false);
        expect(canDiscard(closed())).toBe(true);
        expect(canDiscard(resource())).toBe(false);
    });

    it("is a group of its own, with the action under the first row of each branch only", () => {
        const rows = [
            resource(),
            resource({ remote: true }),
            resource({ name: "assets/nonumber", resourcefor: undefined, resourcefolders: undefined }),
        ];
        expect(firstOfName(rows, rows[0])).toBe(true);
        expect(firstOfName(rows, rows[1])).toBe(false);
        const html = renderToStaticMarkup(
            <ResourceBranchesGroup
                rows={rows}
                trunk="develop"
                busy={false}
                confirming={null}
                setConfirming={() => {}}
                onTidy={() => {}}
            />
        );
        expect(html).toContain("Images and mockups of pull requests and tickets (3)");
        expect(html).toContain("Nothing is deleted while a link still points at it");
        expect(html).toContain("<code>screenshots/pr-2389</code>");
        expect(html).toContain("<code>origin/screenshots/pr-2389</code>");
        expect(html).toContain("<code>assets/nonumber</code>");
        expect(html.match(/Move into pr-assets…/g)).toHaveLength(1);
    });

    it("asks before it acts, naming the folders, the files and what follows", () => {
        const setConfirming = vi.fn();
        const onTidy = vi.fn();
        const idle = renderButtons(ResourceBranchActions, {
            branch: resource(),
            busy: false,
            confirming: false,
            setConfirming,
            onTidy,
        });
        expect(idle.html).toContain(">Move into pr-assets…<");
        idle.buttons[0].props.onClick();
        expect(setConfirming).toHaveBeenCalledWith(true);
        expect(onTidy).not.toHaveBeenCalled();

        const ask = renderButtons(ResourceBranchActions, {
            branch: resource({ resourcefolders: ["2511/", "mockups/2511/"], resourcefiles: 3 }),
            busy: false,
            confirming: true,
            setConfirming,
            onTidy,
        });
        expect(ask.html).toContain('role="alertdialog"');
        expect(ask.html).toContain(
            "Copy 3 files of screenshots/pr-2389 into pr-assets/2511/, pr-assets/mockups/2511/, rewrite the links to the branch"
        );
        expect(ask.html).toContain("Nothing is deleted while a link still points at it");
        expect(ask.html).toContain("Move and delete the branch");
        ask.buttons[0].props.onClick();
        expect(setConfirming).toHaveBeenLastCalledWith(false);
        expect(onTidy).not.toHaveBeenCalled();
        ask.buttons[1].props.onClick();
        expect(onTidy).toHaveBeenCalledTimes(1);

        const one = renderToStaticMarkup(
            <ResourceBranchActions
                branch={resource({ resourcefiles: 1 })}
                busy={false}
                confirming={true}
                setConfirming={() => {}}
                onTidy={() => {}}
            />
        );
        expect(one).toContain("Copy 1 file of screenshots/pr-2389 into pr-assets/2389/");
    });

    it("offers nothing for a branch no ticket names", () => {
        const html = renderToStaticMarkup(
            <ResourceBranchActions
                branch={resource({ resourcefolders: undefined })}
                busy={false}
                confirming={false}
                setConfirming={() => {}}
                onTidy={() => {}}
            />
        );
        expect(html).toBe("");
    });

    it("words the move in French", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            const idle = renderToStaticMarkup(
                <ResourceBranchActions
                    branch={resource()}
                    busy={false}
                    confirming={false}
                    setConfirming={() => {}}
                    onTidy={() => {}}
                />
            );
            expect(idle).toContain(">Ranger dans pr-assets…<");
            const ask = renderToStaticMarkup(
                <ResourceBranchActions
                    branch={resource()}
                    busy={false}
                    confirming={true}
                    setConfirming={() => {}}
                    onTidy={() => {}}
                />
            );
            expect(ask).toContain("Copier 2 fichiers de screenshots/pr-2389 dans pr-assets/2389/");
            expect(ask).toContain("Ranger et supprimer la branche");
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });
});

describe("what moving a resource branch did (#2606)", () => {
    const trunk = "develop";

    it("says where the branch went, how many files and how many texts, and that it is deleted", () => {
        expect(
            tidyResultLines(
                { deleted: ["origin/screenshots/pr-2389", "screenshots/pr-2389"], failed: 0, copied: 2, rewritten: 3 },
                resource(),
                trunk
            )
        ).toEqual([
            "screenshots/pr-2389 was moved into pr-assets/2389/ and deleted.",
            "2 files copied into pr-assets.",
            "3 pull requests, tickets or comments rewritten.",
        ]);
        expect(
            tidyResultLines({ deleted: ["screenshots/pr-2389"], failed: 0, copied: 0, rewritten: 0 }, resource(), trunk)
        ).toEqual([
            "screenshots/pr-2389 was moved into pr-assets/2389/ and deleted.",
            "Its files were already in pr-assets.",
        ]);
    });

    it("says why the branch stayed, with the links that point at it", () => {
        const lines = tidyResultLines(
            {
                deleted: [],
                failed: 1,
                copied: 2,
                rewritten: 1,
                errors: ["screenshots/pr-2389 is kept: u still link to it"],
                errorstext: [
                    {
                        code: "mission.branches.tidyLinked",
                        vars: {
                            branch: "screenshots/pr-2389",
                            links: "https://github.com/a/b/issues/1#issuecomment-2",
                        },
                    },
                ],
            },
            resource(),
            trunk
        );
        expect(lines).toEqual([
            "screenshots/pr-2389 was not deleted.",
            "2 files copied into pr-assets.",
            "1 pull request, ticket or comment rewritten.",
            "screenshots/pr-2389 is kept: https://github.com/a/b/issues/1#issuecomment-2 still link to it.",
        ]);
        const refused = tidyResultLines(
            {
                deleted: [],
                failed: 1,
                errors: ["x"],
                errorstext: [{ code: "mission.branches.tidyTrunkLinked", vars: { branch: "b", links: "docs/a.md" } }],
            },
            resource(),
            trunk
        );
        expect(refused).toEqual([
            "screenshots/pr-2389 was not deleted.",
            "b is kept: files of the trunk still link to it (docs/a.md). Change them first.",
        ]);
    });
});

describe("a closed pull request's branch in the list (#2606)", () => {
    it("shows its pull request and when it was closed without a merge", () => {
        expect(branchReason(closed(), "develop")).toMatch(/^pull request #1200 was closed without being merged on /);
        expect(branchReason(closed(), "develop")).toContain("2026");
        expect(branchReason(closed({ closedat: undefined }), "develop")).toBe(
            "pull request #1200 was closed without being merged"
        );
    });

    it("words it in French", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            expect(branchReason(closed(), "develop")).toMatch(/^la pull request #1200 a été fermée sans fusion le /);
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });

    it("offers to delete it, and only asks", () => {
        const setConfirming = vi.fn();
        const onDiscard = vi.fn();
        const idle = renderButtons(ClosedBranchActions, {
            branch: closed(),
            busy: false,
            confirming: false,
            setConfirming,
            onDiscard,
        });
        expect(idle.html).toContain(">Delete…<");
        idle.buttons[0].props.onClick();
        expect(setConfirming).toHaveBeenCalledWith(true);
        expect(onDiscard).not.toHaveBeenCalled();
    });

    it("names the unmerged commits, the ones the pull request's page does not keep, and says it can restore the branch", () => {
        const setConfirming = vi.fn();
        const onDiscard = vi.fn();
        const ask = renderButtons(ClosedBranchActions, {
            branch: closed(),
            busy: false,
            confirming: true,
            setConfirming,
            onDiscard,
        });
        expect(ask.html).toContain('role="alertdialog"');
        expect(ask.html).toContain(
            "Delete feature/1184-view-states, here and on origin? Pull request #1200 was closed without being merged: these 2 commits are on no other branch."
        );
        expect(ask.html).toContain("<code>a1b2c3d</code>");
        expect(ask.html).toContain("fix(#1184): a commit pushed after");
        expect(ask.html).toContain("feat(#1184): the view states");
        expect(ask.html).toContain("1 commit was pushed after the pull request was closed: its page does not keep it");
        expect(ask.html).toContain(
            "The page of pull request #1200 keeps the commits it carried and can restore the branch."
        );
        ask.buttons[0].props.onClick();
        expect(setConfirming).toHaveBeenLastCalledWith(false);
        expect(onDiscard).not.toHaveBeenCalled();
        ask.buttons[1].props.onClick();
        expect(onDiscard).toHaveBeenCalledTimes(1);
    });

    it("counts the commits it does not list, and says nothing of commits after the pull request when there are none", () => {
        const html = renderToStaticMarkup(
            <ClosedBranchActions
                branch={closed({ commitcount: 14, outsidepr: 0 })}
                busy={false}
                confirming={true}
                setConfirming={() => {}}
                onDiscard={() => {}}
            />
        );
        expect(html).toContain("these 14 commits are on no other branch");
        expect(html).toContain("and 12 more");
        expect(html).not.toContain("discard-outside");
        const single = renderToStaticMarkup(
            <ClosedBranchActions
                branch={closed({ commitcount: 1, commits: [{ sha: "a1b2c3d", subject: "one" }], outsidepr: 0 })}
                busy={false}
                confirming={true}
                setConfirming={() => {}}
                onDiscard={() => {}}
            />
        );
        expect(single).toContain("this commit is on no other branch");
        expect(single).not.toContain("more");
    });

    it("is French in the confirmation, with the colon spaced as French sets it", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            const html = renderToStaticMarkup(
                <ClosedBranchActions
                    branch={closed()}
                    busy={false}
                    confirming={true}
                    setConfirming={() => {}}
                    onDiscard={() => {}}
                />
            );
            expect(html).toContain(
                "Supprimer feature/1184-view-states, ici et sur origin ? La pull request #1200 a été fermée sans fusion : ces 2 commits ne sont sur aucune autre branche."
            );
            expect(html).toContain("1 commit a été poussé après la fermeture de la pull request");
            expect(html).toContain("Supprimer la branche");
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });

    it("offers nothing for another branch", () => {
        const html = renderToStaticMarkup(
            <ClosedBranchActions
                branch={resource()}
                busy={false}
                confirming={false}
                setConfirming={() => {}}
                onDiscard={() => {}}
            />
        );
        expect(html).toBe("");
    });
});
