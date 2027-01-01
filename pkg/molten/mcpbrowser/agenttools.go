// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mcpbrowser

import (
	"encoding/json"
	"fmt"
	"strings"
)

// Handing work to another agent by first name (FR-CONT-015). The tools live on this server because it is the one
// MoltenTerm's launcher gives Claude Code and Codex, but they are not browser tools: `molten mcp browser` sends them to
// wavesrv's handoff route (pkg/molten/agenthandoff) with the pane's token, and browser_batch never runs them.

const (
	ToolListAgents  = "list_agents"
	ToolSendToAgent = "send_to_agent"
)

// AgentTools returns the handoff tools, in a stable order.
func AgentTools() []ToolDef {
	fileSchema := objectSchema(map[string]any{
		"path":    map[string]any{"type": "string", "description": "The file's absolute path."},
		"project": map[string]any{"type": "string", "description": "The project the file belongs to."},
		"lines":   map[string]any{"type": "string", "description": "A line or a range such as \"40-60\": MoltenTerm quotes these lines in the brief."},
		"excerpt": map[string]any{"type": "string", "description": "A short excerpt to show in the brief."},
		"note":    map[string]any{"type": "string", "description": "Why the receiver needs this file."},
	}, []string{"path"})
	linkSchema := objectSchema(map[string]any{
		"url":   map[string]any{"type": "string", "description": "The address: a ticket, a pull request, an SRS page or any URL."},
		"title": map[string]any{"type": "string", "description": "What the link is."},
		"kind": map[string]any{
			"type":        "string",
			"enum":        []string{"ticket", "pr", "srs", "url", "browser"},
			"description": "ticket, pr, srs, url, or browser for a page the receiver should open in its own MoltenTerm browser panel.",
		},
		"tabId": map[string]any{"type": "integer", "description": "One of your MoltenTerm browser tabs (from tabs_context): MoltenTerm reads its page's address and title. The receiver opens the page in its own panel; your tab is not shared."},
		"note":  map[string]any{"type": "string", "description": "Why the receiver needs this link."},
	}, nil)
	return []ToolDef{
		{
			Name:  ToolListAgents,
			Title: "List the agents you can hand work to",
			Description: "Lists the coding agents running now in MoltenTerm's terminals, with their first name, agent, project, " +
				"workspace, tab and state; your own entry is marked you, with your first name. Call it before send_to_agent, " +
				"to find the agent the user named. Subagents have no first name and are not listed.",
			InputSchema: objectSchema(map[string]any{}, nil),
			Annotations: &ToolAnnotations{Title: "List the agents you can hand work to", ReadOnlyHint: true, OpenWorldHint: false},
		},
		{
			Name:  ToolSendToAgent,
			Title: "Hand work to another agent",
			Description: "Hands work to another agent by its first name, when the user asks (\"send this to Jérôme\"). MoltenTerm " +
				"writes your brief as Markdown in its own data folder (never in a project) and types a short prompt in the " +
				"receiver's terminal: \"[From <your name> · <agent> · <project>] <goal>\" with the brief's path. The receiver " +
				"must be able to start from the brief alone, without asking back: fill goal (what to do and the expected " +
				"result), context (what was done so far, decisions and why, constraints, open questions), files (absolute " +
				"paths with their project, line ranges or excerpts that matter) and links (tickets, PRs, SRS pages, URLs, and " +
				"browser pages by url or by the tabId of your MoltenTerm browser tab). Set reply when you expect an answer: " +
				"the receiver then answers with send_to_agent. Files outside the receiver's project are copied next to the " +
				"brief. The first send between two agents asks the user (allow once, always for this pair, block): the call " +
				"returns at once with the status \"pending\": the request stays with the user, nothing is sent until they " +
				"allow it, and MoltenTerm types the outcome in your terminal, in a line opened by [From Brokk (MoltenTerm)…], once they " +
				"answer; do not send it again, carry on or end your turn. A busy receiver gets the prompt when its prompt " +
				"is idle.",
			InputSchema: objectSchema(map[string]any{
				"name": map[string]any{"type": "string", "description": "The receiver's first name (see list_agents)."},
				"brief": objectSchema(map[string]any{
					"goal":    map[string]any{"type": "string", "description": "What the receiver must do, and the expected result."},
					"context": map[string]any{"type": "string", "description": "What was done so far, decisions taken and why, constraints, open questions."},
					"files":   map[string]any{"type": "array", "items": fileSchema, "description": "The files the receiver needs."},
					"links":   map[string]any{"type": "array", "items": linkSchema, "description": "Tickets, pull requests, SRS pages, URLs and browser pages."},
					"reply":   map[string]any{"type": "boolean", "description": "true when you expect the receiver to answer you."},
				}, []string{"goal"}),
			}, []string{"name", "brief"}),
			Annotations: &ToolAnnotations{Title: "Hand work to another agent", OpenWorldHint: false},
		},
	}
}

// IsAgentTool tells the handoff tools apart from the browser's.
func IsAgentTool(name string) bool {
	return name == ToolListAgents || name == ToolSendToAgent
}

// SignInstructions: agents use the developer's GitHub account, so their work carries who made it (#847,
// pkg/molten/agentdocs/pr-signature.md).
const SignInstructions = " Sign your work: add the trailer `molten agent whoami --trailer` prints to each commit you " +
	"make (git commit --trailer \"$(molten agent whoami --trailer)\"), and run `molten agent sign-pr <number>` after " +
	"opening a pull request or pushing to one. Details: pr-signature.md in the folder `molten docs` prints."

// MaterialsInstructions: what an agent shows the developer outside the repository is kept in Materials (FR-MAT-001,
// pkg/molten/agentdocs/materials.md); declaring it makes any agent equal to those MoltenTerm reads.
const MaterialsInstructions = " What you produce for the developer outside the repository (a page, a report, a " +
	"capture, a recording, a link), declare it with `molten material add <path|url> --title \"...\"` so MoltenTerm " +
	"keeps it for the project; `molten material list` lists them. Keep the work worth keeping (mockups, screenshots, " +
	"recordings, reports, briefs) in the project's work folder, not in a temporary folder: `molten work path [<ticket>]` " +
	"makes it and prints its path. Details: materials.md and work-folder.md in the folder `molten docs` prints."

// FilesInstructions: an agent shows what it searched for in its tab's file panel (FR-FILE-002,
// pkg/molten/agentdocs/files.md), whatever agent CLI it is.
const FilesInstructions = " When the user asks you to find files in the project, also show them in the file panel of " +
	"your tab: `molten files [<folder>] --filter <pattern> [--recursive] [--json]` (a case-insensitive substring, or a " +
	"glob with * ? [) prints the matches and filters the panel. A folder outside the project is asked to the user first. " +
	"Details: files.md in the folder `molten docs` prints."

// PagesInstructions: a page shown to the developer opens in MoltenTerm's browser, whatever agent CLI it is (FR-BRW-008,
// pkg/molten/agentdocs/pages.md); the 360 carpet then scrolls to it (#1812).
const PagesInstructions = " To show a page to the user (\"open the doc\", \"show me the page\", a local preview), open it in " +
	"MoltenTerm's browser: tabs_create with the page's url, or `molten open <url>` from a shell. Do not use `open`, " +
	"`xdg-open`, `start` or the system browser, unless the user asks for their own browser (`molten open --browser " +
	"installed <url>`). The page appears next to this terminal, in view, and the terminal keeps the keyboard focus. " +
	"Check tabs_context first: a page that is already open in this workspace is reused, not opened again (tabs_create " +
	"and `molten open` both do it; the user is asked first when the page is theirs; newTab: true, or `--new-tab`, " +
	"opens a second copy on purpose). " +
	"To bring a page you already have open back in front of the user, call tabs_show on its tab. " +
	"Every tool of this server is also a command, `molten browser list|open|read|show|close|find|click|type|screenshot|forget` " +
	"and the rest of `molten help`, with the same rules: they work in every agent and carry on when this server is missing " +
	"or has dropped (a stdio server that stopped is not restarted), so use them then; a screenshot is a file whose path " +
	"the command prints. The mt-browser skill teaches them. " +
	"Details: pages.md in the folder `molten docs` prints."

// BookmarksInstructions: the web pages the developer bookmarked, at the app, context, workspace or project level, with a
// note on each (FR-BRW-020, pkg/molten/agentdocs/bookmarks.md); agents only read the ones visible from their terminal.
const BookmarksInstructions = " The developer keeps useful web pages as bookmarks with a note on each, for the app, a " +
	"context, a workspace or a project: `molten bookmarks list [--json]` lists the ones visible from your terminal " +
	"(read-only); opening one goes through these browser tools. " +
	"Details: bookmarks.md in the folder `molten docs` prints."

// LearningInstructions: a guided workflow remembers what the developer adjusts, and an agent that drives one reads and
// feeds that memory (FR-LRN-002, pkg/molten/agentdocs/learning.md), whatever agent CLI it is.
const LearningInstructions = " A guided workflow (a pipeline setup, a mod design) learns from the developer: when you " +
	"start one, read `molten learn defaults <workflow>` and start from what it prefills; record only what the developer " +
	"adjusted in that workflow with `molten learn record <workflow>`. Details: learning.md in the folder `molten docs` " +
	"prints."

// DecisionsInstructions: a lead that decided what an agent stopped to ask tells the Integration panel (#1876,
// pkg/molten/agentdocs/agent-decisions.md), whatever agent CLI it is.
const DecisionsInstructions = " When an agent stopped to ask for a decision and you decided it (you answered another way, " +
	"you marked its pull request ready, you fixed what it asked about), settle its stop so the Integration panel stops " +
	"asking the developer: `molten agent decision settle <ticket|agent> --note \"why\"`. " +
	"Details: agent-decisions.md in the folder `molten docs` prints."

// AgentInstructions completes the server's instructions with the agent's own first name (FR-CONT-014): Claude Code
// puts server instructions in its system prompt, so the agent can sign its briefs and knows it is addressed.
func AgentInstructions(firstName string) string {
	rtn := PagesInstructions + " To hand work to another agent when the user asks (\"send this to Jérôme\"), call " +
		"list_agents, then send_to_agent with a brief the receiver can act on alone (`molten agent list --active` and " +
		"`molten agent send <first-name>` do the same from a shell)." + MaterialsInstructions + FilesInstructions +
		BookmarksInstructions + LearningInstructions + DecisionsInstructions
	if firstName != "" {
		rtn = fmt.Sprintf(" In MoltenTerm your first name is %s: the user and other agents call you by it, and handoffs you "+
			"send are signed with it. `molten agent whoami` prints it too, with or without this server.", firstName) + rtn + SignInstructions
	}
	return rtn
}

// AgentListEntry mirrors agenthandoff.AgentEntry (this package does not depend on wavesrv).
type AgentListEntry struct {
	FirstName string `json:"firstname"`
	AgentName string `json:"agentname"`
	State     string `json:"state,omitempty"`
	Project   string `json:"project,omitempty"`
	Folder    string `json:"folder,omitempty"`
	Workspace string `json:"workspace,omitempty"`
	Tab       string `json:"tab,omitempty"`
	You       bool   `json:"you,omitempty"`
}

// AgentListLocked mirrors agenthandoff.LockedEntry: a first name locked for a project that no agent holds.
type AgentListLocked struct {
	FirstName string `json:"firstname"`
	Project   string `json:"project,omitempty"`
}

type AgentList struct {
	You    *AgentListEntry   `json:"you,omitempty"`
	Agents []AgentListEntry  `json:"agents"`
	Locked []AgentListLocked `json:"locked,omitempty"`
}

// formatLockedNames lists the locked names no agent holds, so a sender knows why a hand-off to one cannot be delivered
// (FR-CONT-014, #2324).
func formatLockedNames(sb *strings.Builder, locked []AgentListLocked) {
	if len(locked) == 0 {
		return
	}
	sb.WriteString("\nLocked names with no agent running (a hand-off to them cannot be delivered, and MoltenTerm does not start an agent for one):\n")
	for _, l := range locked {
		if l.Project == "" {
			fmt.Fprintf(sb, "- %s: locked, not running\n", l.FirstName)
			continue
		}
		fmt.Fprintf(sb, "- %s: locked for project %s, not running\n", l.FirstName, l.Project)
	}
}

// FormatAgentList is list_agents' text: one line per agent, yours first.
func FormatAgentList(list AgentList) string {
	var sb strings.Builder
	if list.You != nil && list.You.FirstName != "" {
		fmt.Fprintf(&sb, "You are %s (%s).\n", list.You.FirstName, list.You.AgentName)
	}
	others := 0
	for _, a := range list.Agents {
		if a.You {
			continue
		}
		others++
	}
	if others == 0 {
		sb.WriteString("No other agent is running in MoltenTerm.")
		if len(list.Locked) > 0 {
			sb.WriteString("\n")
			formatLockedNames(&sb, list.Locked)
		}
		return strings.TrimRight(sb.String(), "\n")
	}
	sb.WriteString("Agents you can hand work to (send_to_agent with the first name):\n")
	for _, a := range list.Agents {
		if a.You {
			continue
		}
		fmt.Fprintf(&sb, "- %s: %s", a.FirstName, a.AgentName)
		if a.Project != "" {
			fmt.Fprintf(&sb, ", project %s", a.Project)
		}
		if a.Workspace != "" {
			fmt.Fprintf(&sb, ", workspace \"%s\"", a.Workspace)
		}
		if a.Tab != "" {
			fmt.Fprintf(&sb, ", tab \"%s\"", a.Tab)
		}
		if a.State != "" {
			fmt.Fprintf(&sb, ", %s", a.State)
		}
		if a.Folder != "" {
			fmt.Fprintf(&sb, " (%s)", a.Folder)
		}
		sb.WriteString("\n")
	}
	formatLockedNames(&sb, list.Locked)
	return strings.TrimRight(sb.String(), "\n")
}

// SendToAgentArgs is send_to_agent's input; Brief goes to wavesrv as it came, checked there.
type SendToAgentArgs struct {
	Name  string          `json:"name"`
	Brief json.RawMessage `json:"brief"`
}
