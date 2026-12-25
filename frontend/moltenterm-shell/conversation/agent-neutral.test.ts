// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Conversation view holds no agent's name (FR-CONV-004, AC-3, #3071): what differs from one agent to another (whether its
// session is read, whether the field may type into its terminal, its words for a tool) is a capability that wavesrv's adapters and
// the compatibility matrix give, never a test on "claude" or "codex" in the view. Adding an agent takes an adapter and recorded
// samples, and no line here. The guard reads every source of the conversation folder (not its tests) and fails on a string, a
// template, an identifier or a name of a property that is an agent's id or a word of its name; a comment may name an agent. The
// scan runs while the file is collected: no tree is read inside a test.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Folder = join(Root, "frontend", "moltenterm-shell", "conversation");
const SourceFile = /\.[cm]?[jt]sx?$/;
const TestFile = /\.(test|spec)\.[cm]?[jt]sx?$/;

// The ids of the agents MoltenTerm knows (pkg/molten/agentstate.go) and the words of their names. "cursor" is also a CSS word
// (cursor-pointer): it is matched as a whole word only, never inside an identifier or beside a hyphen.
const AgentWords = [
    "claude",
    "codex",
    "gemini",
    "opencode",
    "kimi",
    "qwen",
    "antigravity",
    "copilot",
    "cursor",
    "grok",
    "vibe",
];
const WholeWord = new RegExp(`(?<![\\w-])(${AgentWords.join("|")})(?![\\w-])`, "i");
const InsideIdentifier = new RegExp(`(${AgentWords.filter((w) => w !== "cursor").join("|")})`, "i");

// What the file's code says about an agent, comments left out.
export function agentNamesOf(file: string, source: string): string[] {
    const sf = ts.createSourceFile(
        file,
        source,
        ts.ScriptTarget.Latest,
        true,
        /\.[cm]?tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const found: string[] = [];
    const where = (node: ts.Node) => `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
    const text = (node: ts.Node, value: string, kind: string) => {
        if (WholeWord.test(value)) {
            found.push(`${where(node)}: ${kind} "${value}" names an agent`);
        }
    };
    const walk = (node: ts.Node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
            text(node, node.text, "the text");
        } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
            text(node, node.text, "the template");
        } else if (ts.isJsxText(node)) {
            text(node, node.text, "the JSX text");
        } else if (ts.isIdentifier(node) && InsideIdentifier.test(node.text)) {
            found.push(`${where(node)}: the name ${node.text} names an agent`);
        }
        ts.forEachChild(node, walk);
    };
    walk(sf);
    return found;
}

function sourcesOf(dir: string): string[] {
    return (readdirSync(dir, { recursive: true, encoding: "utf8" }) as string[])
        .filter((f) => SourceFile.test(f) && !TestFile.test(f))
        .map((f) => join(dir, f));
}

const Sources = sourcesOf(Folder);
const Named: string[] = [];
for (const file of Sources) {
    Named.push(...agentNamesOf(relative(Root, file), readFileSync(file, "utf8")));
}

describe("the conversation view holds no agent's name", () => {
    it("reads the sources of the view, and finds none that tests the agent it shows", () => {
        expect(Sources.length).toBeGreaterThan(20);
        expect(Named).toEqual([]);
    });

    // The guard must fail on what it guards against, whatever the shape: a test that cannot fail guards nothing.
    it("fails on a comparison, a set, a switch, a property, a template and a name of its own", () => {
        const bad: [string, string][] = [
            ["a comparison", `const wide = agent === "codex";`],
            ["an id in a set", `const Reads = new Set(["claude", "codex"]);`],
            ["a switch", `switch (agent) { case "claude": return 1; }`],
            ["a property", `const Kinds = { claude: 1 };`],
            ["a template", "const run = `claude|${started}`;"],
            ["a name of its own", `const isCodex = agent === id;`],
            ["a display name", `const label = "Claude Code";`],
            ["a function", `function readsCodex(agent: string) { return true; }`],
            ["a JSX text", `const x = <b>Codex</b>;`],
            ["a word of another agent", `const a = "Kimi";`],
        ];
        for (const [what, source] of bad) {
            expect(agentNamesOf("view.tsx", source), what).not.toEqual([]);
        }
    });

    it("lets a comment and the words that only look like a name pass", () => {
        const good = [
            `// The agent's id ("claude"), "" when none runs.\nconst id = agent;`,
            `/* codex, kimi */ const id = agent;`,
            `const c = "mt-ask-row cursor-pointer";`,
            `const c = cn("cursor-pointer");`,
            `const family = matrix.features.conversation;`,
        ];
        for (const source of good) {
            expect(agentNamesOf("view.tsx", source), source).toEqual([]);
        }
    });
});
