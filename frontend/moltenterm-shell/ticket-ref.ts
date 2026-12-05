// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The one place the renderer maps a branch, or a pull request, to its ticket (#2700); pkg/molten/ticketref is the
// same resolver in wavesrv. MoltenTerm works without SaaSFoundry, so feat/12-x and 12-x are ticket 12 on every
// surface. A pull request's ticket is its first closing issue, else its head branch read with the project's naming
// (.saasfoundry.json workflow.branchNaming) when the caller has it, else with the default naming. Both resolvers read
// the cases of pkg/molten/ticketref/testdata/branches.json. Pure, so it is tested without a window.

export type BranchNaming = Record<string, string>;
export type TicketFrom = "closing" | "branch" | "";

// Must match DefaultBranchPattern in pkg/molten/ticketref/ticketref.go: <type>/<N>-…, <type>/<N> or <N>-…, <type>
// being a conventional commit type or a usual branch kind (any case). Another prefix (deps/2024-x) names no ticket.
const DefaultBranchTypes =
    "feature|feat|fix|bugfix|hotfix|chore|docs|doc|refactor|perf|test|tests|style|ci|build|revert|task|issue|story";
const DefaultBranchPattern = new RegExp(`^(?:(?:${DefaultBranchTypes})/)?(\\d{1,9})(?:[-_]|$)`, "i");

const compiled = new WeakMap<BranchNaming, RegExp[]>();

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
}

// The declared patterns that carry {N}, in the order of their keys, then the default one.
function namingExpressions(naming: BranchNaming): RegExp[] {
    if (naming == null) {
        return [DefaultBranchPattern];
    }
    const known = compiled.get(naming);
    if (known != null) {
        return known;
    }
    const rtn: RegExp[] = [];
    for (const key of Object.keys(naming).sort()) {
        const pattern = naming[key];
        if (typeof pattern !== "string" || !pattern.includes("{N}")) {
            continue;
        }
        const expr = escapeRegExp(pattern).replace(/\\\{([A-Za-z]+)\\\}/g, (_, field: string) => {
            if (field === "N") {
                return "(\\d{1,9})";
            }
            return field === "description" ? ".*" : "[^/]*";
        });
        try {
            rtn.push(new RegExp(`^${expr}$`));
        } catch {
            // A pattern that does not compile names nothing.
        }
    }
    rtn.push(DefaultBranchPattern);
    compiled.set(naming, rtn);
    return rtn;
}

// The ticket a branch names, 0 when it names none.
export function ticketOfBranch(branch: string, naming?: BranchNaming): number {
    const name = (branch ?? "").trim();
    if (name === "") {
        return 0;
    }
    for (const re of namingExpressions(naming)) {
        const m = re.exec(name);
        const n = m == null ? 0 : Number(m[1]);
        if (n > 0) {
            return n;
        }
    }
    return 0;
}

// The first issue a pull request closes, 0 when it closes none.
export function closingTicket(closing: readonly number[]): number {
    return (closing ?? []).find((n) => n > 0) ?? 0;
}

// A pull request's ticket and where it was read: its first closing issue, else its head branch.
export function ticketOfPr(
    closing: readonly number[],
    branch: string,
    naming?: BranchNaming
): { ticket: number; from: TicketFrom } {
    const closes = closingTicket(closing);
    if (closes > 0) {
        return { ticket: closes, from: "closing" };
    }
    const named = ticketOfBranch(branch, naming);
    return named > 0 ? { ticket: named, from: "branch" } : { ticket: 0, from: "" };
}
