// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/agentdocs"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
)

// The molten guides for every coding agent (FR-MORPH-006, FR-MORPH-009, DS-MORPH-008; FR-MC-008; FR-MORPH-011):
// `/mt-morph` turns a request into a morph, `/mt-pipeline` connects a project to Mission Control, `/mt-bug`
// reports a MoltenTerm bug to its developers, `/mt-browser` teaches the agent `molten browser`. The agents follow the SaaSFoundryAI agent
// catalog (`sf agents catalog`). Each guide (agentdocs/*.md) is rendered into each agent's own format, at user level
// so it works in every folder. Paths and invocations were checked against each agent's documentation on 2026-10-01;
// they change with the agents, so each profile keeps them in one place.

// Every skill MoltenTerm installs into an agent starts with GuideNamePrefix, as SaaSFoundryAI's start with `sf-`: the
// user sees where a slash command comes from, and molten removes only what carries the prefix and its marker (#2796).
// A new guide takes the prefix too: TestEveryGuideNameStartsWithTheMtPrefix fails otherwise.
const GuideNamePrefix = "mt-"

const AgentGuideName = GuideNamePrefix + "morph"
const PipelineGuideName = GuideNamePrefix + "pipeline"
const BugGuideName = GuideNamePrefix + "bug"
const BrowserGuideName = GuideNamePrefix + "browser"
const agentRequestPlaceholder = "{{REQUEST}}"
const browserCommandsPlaceholder = "{{BROWSER_COMMANDS}}"
const localCiRulePlaceholder = "{{LOCAL_CI_RULE}}"
const heavyWorkRulePlaceholder = "{{HEAVY_WORK_RULE}}"
const sandboxRulePlaceholder = "{{SANDBOX_RULE}}"
const sfIdentityRulePlaceholder = "{{SF_IDENTITY_RULE}}"
const workFolderRulePlaceholder = "{{WORK_FOLDER_RULE}}"
const sfAgentIdPlaceholder = "{{SF_AGENT_ID}}"
const agentDescription = "Turn a plain-language request into a morph of MoltenTerm with the molten command"

type AgentGuide struct {
	Name         string
	Description  string
	File         string
	ArgumentHint string
	// ModelInvocable: the agent may load the guide itself when its work calls for it, instead of only when the user
	// types its slash command. The other guides are requests the user makes (a morph, a pipeline, a bug report); this
	// one is the agent's own reference for a tool it uses (mt-browser, #3044).
	ModelInvocable bool
	// The current guide that took over from a retired one; empty for a current guide.
	ReplacedBy string
}

var AgentGuides = []AgentGuide{
	{
		Name:         AgentGuideName,
		Description:  agentDescription,
		File:         agentdocs.GuideFile,
		ArgumentHint: "<what you want MoltenTerm to do>",
	},
	{
		Name:         PipelineGuideName,
		Description:  "Connect this project to MoltenTerm's Mission Control: reuse its scripts and CI, create what is missing, write .molten/project.json",
		File:         agentdocs.PipelineGuideFile,
		ArgumentHint: "[what to connect or create]",
	},
	{
		Name:         BugGuideName,
		Description:  "Report a MoltenTerm bug to its developers: search the existing and fixed issues first, file only with the user's approval",
		File:         agentdocs.BugGuideFile,
		ArgumentHint: "<what went wrong in MoltenTerm>",
	},
	{
		Name: BrowserGuideName,
		Description: "Drive MoltenTerm's browser panel with the molten browser commands, no MCP server needed (open a page, find, click, type, " +
			"take a screenshot, read it), and holds who you are in MoltenTerm (your first name, signing your commits and pull requests, handing work to another agent). " +
			"Use it whenever you open, read or drive a web page, when the molten-browser tools are missing or dropped, and when you need your first name or to sign your work",
		File:           agentdocs.BrowserGuideFile,
		ArgumentHint:   "[what to do in the browser]",
		ModelInvocable: true,
	},
}

// Guides earlier versions installed under another name: `/morph` replaced `/molten-feature` (FR-MORPH-009), and #2796
// gave every guide the `mt-` prefix. Install and Remove delete them, but only where molten wrote them: a folder or
// file of the same name that carries no molten marker is the user's own and stays.
var RetiredGuides = []AgentGuide{
	{Name: "molten-feature", ReplacedBy: AgentGuideName},
	{Name: "morph", ReplacedBy: AgentGuideName},
	{Name: "molten-pipeline", ReplacedBy: PipelineGuideName},
	{Name: "molten-bug", ReplacedBy: BugGuideName},
}

// Every file molten writes carries this marker, so that `molten agent remove` only deletes its own files.
// The first group is the guide's name, the second its version. It matches the `mt-` names and the retired ones, so a
// retired guide is found. The leftmost match wins: in `mt-morph` it starts at `mt-`, so the retired `morph` inside
// that name is never taken for it.
var agentMarkerRegex = regexp.MustCompile(`(mt-[a-z][a-z0-9-]*|molten-[a-z]+|morph) v(\S+), installed by molten agent install`)

type AgentEnv struct {
	Home    string
	DataDir string
	Getenv  func(string) string
}

type AgentProfile struct {
	Id   string
	Name string
	// The program looked up on the login shell's PATH to install the guides at start (FR-ONB-006); none for generic.
	Executable string
	// {name} is the guide's name, <request> what the user adds.
	Invocation string
	Format     string
	path       func(env AgentEnv, name string) string
	render     func(guide AgentGuide, body string, marker string) string
}

type AgentGuideStatus struct {
	Name       string `json:"name"`
	Path       string `json:"path"`
	Invocation string `json:"invocation"`
	Installed  bool   `json:"installed"`
	Version    string `json:"version,omitempty"`
	// A file molten did not write is at the install path; molten leaves it alone.
	Foreign bool `json:"foreign,omitempty"`
}

// The top-level fields describe mt-morph, the first guide; Guides lists every guide.
type AgentStatus struct {
	Id         string             `json:"id"`
	Name       string             `json:"name"`
	Path       string             `json:"path"`
	Invocation string             `json:"invocation"`
	Format     string             `json:"format"`
	Installed  bool               `json:"installed"`
	Version    string             `json:"version,omitempty"`
	Foreign    bool               `json:"foreign,omitempty"`
	Guides     []AgentGuideStatus `json:"guides"`
	// The user ran `molten agent remove`: MoltenTerm no longer installs the guides at start.
	Declined bool `json:"declined,omitempty"`
}

func envOr(env AgentEnv, name string, fallback string) string {
	if env.Getenv != nil {
		if value := env.Getenv(name); value != "" {
			return value
		}
	}
	return fallback
}

func markdownWithFrontmatter(frontmatter []string, marker string, body string) string {
	return "---\n" + strings.Join(frontmatter, "\n") + "\n---\n\n<!-- " + marker + " -->\n\n" + body
}

func skillFrontmatter(guide AgentGuide, extra ...string) []string {
	return append([]string{"name: " + guide.Name, "description: " + guide.Description}, extra...)
}

// TOML multi-line basic strings treat backslashes as escapes and end at three quotes.
func tomlMultiline(text string) string {
	text = strings.ReplaceAll(text, `\`, `\\`)
	return strings.ReplaceAll(text, `"""`, `""\"`)
}

// The request is said in words, as for Codex: these agents' docs document no argument placeholder (#1680).
func renderPlainSkill(guide AgentGuide, body string, marker string, extra ...string) string {
	body = strings.ReplaceAll(body, agentRequestPlaceholder, "The request is the text the user wrote after `/"+guide.Name+"` in their message.")
	return markdownWithFrontmatter(skillFrontmatter(guide, extra...), marker, body)
}

var AgentProfiles = []AgentProfile{
	{
		Id:         "claude-code",
		Executable: "claude",
		Name:       "Claude Code",
		Invocation: "/{name} <request>",
		Format:     "skill",
		path: func(env AgentEnv, name string) string {
			return filepath.Join(envOr(env, "CLAUDE_CONFIG_DIR", filepath.Join(env.Home, ".claude")), "skills", name, "SKILL.md")
		},
		render: func(guide AgentGuide, body string, marker string) string {
			body = strings.ReplaceAll(body, agentRequestPlaceholder, "$ARGUMENTS")
			extra := []string{"argument-hint: " + guide.ArgumentHint}
			if !guide.ModelInvocable {
				extra = append(extra, "disable-model-invocation: true")
			}
			return markdownWithFrontmatter(skillFrontmatter(guide, extra...), marker, body)
		},
	},
	{
		Id:         "codex",
		Executable: "codex",
		Name:       "Codex",
		Invocation: "${name} <request>",
		Format:     "skill",
		path: func(env AgentEnv, name string) string {
			return filepath.Join(env.Home, ".agents", "skills", name, "SKILL.md")
		},
		render: func(guide AgentGuide, body string, marker string) string {
			// ~/.agents/skills is also read by Gemini CLI, Kimi, Copilot CLI, Cursor, Grok Build and Mistral Vibe (#1680),
			// which call the skill with /<name>: the sentence names both calls.
			body = strings.ReplaceAll(body, agentRequestPlaceholder, "The request is the text the user wrote after `$"+guide.Name+"` (or `/"+guide.Name+"`) in their message.")
			return markdownWithFrontmatter(skillFrontmatter(guide), marker, body)
		},
	},
	{
		Id:         "gemini-cli",
		Executable: "gemini",
		Name:       "Gemini CLI",
		Invocation: "/{name} <request>",
		Format:     "custom command",
		path: func(env AgentEnv, name string) string {
			return filepath.Join(env.Home, ".gemini", "commands", name+".toml")
		},
		render: func(guide AgentGuide, body string, marker string) string {
			body = strings.ReplaceAll(body, agentRequestPlaceholder, "{{args}}")
			return fmt.Sprintf("# %s\ndescription = %q\nprompt = \"\"\"\n%s\"\"\"\n", marker, guide.Description, tomlMultiline(body))
		},
	},
	{
		Id:         "qwen-code",
		Executable: "qwen",
		Name:       "Qwen Code",
		Invocation: "/{name} <request>",
		Format:     "custom command",
		path: func(env AgentEnv, name string) string {
			return filepath.Join(env.Home, ".qwen", "commands", name+".md")
		},
		render: func(guide AgentGuide, body string, marker string) string {
			body = strings.ReplaceAll(body, agentRequestPlaceholder, "{{args}}")
			return markdownWithFrontmatter([]string{"description: " + guide.Description}, marker, body)
		},
	},
	{
		Id:         "kimi",
		Executable: "kimi",
		Name:       "Kimi Code",
		Invocation: "/skill:{name} <request>",
		Format:     "skill",
		path: func(env AgentEnv, name string) string {
			return filepath.Join(envOr(env, "KIMI_CODE_HOME", filepath.Join(env.Home, ".kimi-code")), "skills", name, "SKILL.md")
		},
		render: func(guide AgentGuide, body string, marker string) string {
			body = strings.ReplaceAll(body, agentRequestPlaceholder, "$ARGUMENTS")
			return markdownWithFrontmatter(skillFrontmatter(guide), marker, body)
		},
	},
	// The subscription CLIs of #1680, their user-level skill folders checked against the vendors' docs on 2026-11-01:
	// each calls a skill with /<name>. Antigravity CLI shares ~/.gemini/config/skills with the Antigravity app.
	{
		Id:         AgentIdAntigravity,
		Executable: "agy",
		Name:       "Antigravity CLI",
		Invocation: "/{name} <request>",
		Format:     "skill",
		path: func(env AgentEnv, name string) string {
			return filepath.Join(env.Home, ".gemini", "config", "skills", name, "SKILL.md")
		},
		render: func(guide AgentGuide, body string, marker string) string {
			return renderPlainSkill(guide, body, marker)
		},
	},
	{
		Id:         AgentIdCopilot,
		Executable: "copilot",
		Name:       "GitHub Copilot CLI",
		Invocation: "/{name} <request>",
		Format:     "skill",
		path: func(env AgentEnv, name string) string {
			return filepath.Join(envOr(env, "COPILOT_HOME", filepath.Join(env.Home, ".copilot")), "skills", name, "SKILL.md")
		},
		render: func(guide AgentGuide, body string, marker string) string {
			return renderPlainSkill(guide, body, marker)
		},
	},
	{
		// Cursor's docs give ~/.cursor/skills for Cursor's agent; its CLI page does not say whether the CLI reads them.
		Id:         AgentIdCursor,
		Executable: "agent",
		Name:       "Cursor CLI",
		Invocation: "/{name} <request>",
		Format:     "skill",
		path: func(env AgentEnv, name string) string {
			return filepath.Join(env.Home, ".cursor", "skills", name, "SKILL.md")
		},
		render: func(guide AgentGuide, body string, marker string) string {
			return renderPlainSkill(guide, body, marker)
		},
	},
	{
		Id:         AgentIdGrok,
		Executable: "grok",
		Name:       "Grok Build",
		Invocation: "/{name} <request>",
		Format:     "skill",
		path: func(env AgentEnv, name string) string {
			return filepath.Join(env.Home, ".grok", "skills", name, "SKILL.md")
		},
		render: func(guide AgentGuide, body string, marker string) string {
			extra := []string{"user-invocable: true"}
			if !guide.ModelInvocable {
				extra = append(extra, "disable-model-invocation: true")
			}
			return renderPlainSkill(guide, body, marker, extra...)
		},
	},
	{
		// A Vibe skill is a slash command only with user-invocable: true.
		Id:         AgentIdVibe,
		Executable: "vibe",
		Name:       "Mistral Vibe",
		Invocation: "/{name} <request>",
		Format:     "skill",
		path: func(env AgentEnv, name string) string {
			return filepath.Join(envOr(env, "VIBE_HOME", filepath.Join(env.Home, ".vibe")), "skills", name, "SKILL.md")
		},
		render: func(guide AgentGuide, body string, marker string) string {
			return renderPlainSkill(guide, body, marker, "user-invocable: true")
		},
	},
	{
		Id:         "generic",
		Name:       "Generic coding agent",
		Invocation: "Read <path> and follow it with my request: <request>",
		Format:     "instruction file",
		path: func(env AgentEnv, name string) string {
			return filepath.Join(env.DataDir, "molten", "agents", name+".md")
		},
		render: func(guide AgentGuide, body string, marker string) string {
			body = strings.ReplaceAll(body, agentRequestPlaceholder, "The request is in the message that pointed you to this file.")
			return "<!-- " + marker + " -->\n\n" + body
		},
	},
}

func FindAgent(id string) (AgentProfile, error) {
	ids := []string{}
	for _, profile := range AgentProfiles {
		if profile.Id == id {
			return profile, nil
		}
		ids = append(ids, profile.Id)
	}
	return AgentProfile{}, fmt.Errorf("unknown agent %q; supported: %s", id, strings.Join(ids, ", "))
}

func agentMarker(guide string, version string, agentId string) string {
	return fmt.Sprintf("%s v%s, installed by molten agent install %s; molten agent remove %s deletes it", guide, version, agentId, agentId)
}

func FindGuide(name string) (AgentGuide, error) {
	for _, guide := range AgentGuides {
		if guide.Name == name {
			return guide, nil
		}
	}
	return AgentGuide{}, fmt.Errorf("unknown guide %q", name)
}

func GuideSource() (string, error) {
	return guideSource(AgentGuides[0])
}

func guideSource(guide AgentGuide) (string, error) {
	data, err := agentdocs.Files.ReadFile(guide.File)
	if err != nil {
		return "", err
	}
	return expandGuideIncludes(string(data))
}

// LocalCiRule is the text telling an agent to run a project's local CI through `molten ci run`: one source for the
// guides and for the briefing of a run. It carries the heavy-work rule (HeavyWorkRule): both are about running tests.
func LocalCiRule() (string, error) {
	data, err := agentdocs.Files.ReadFile(agentdocs.LocalCiRuleFile)
	if err != nil {
		return "", err
	}
	body := string(data)
	if strings.Contains(body, heavyWorkRulePlaceholder) {
		rule, err := HeavyWorkRule()
		if err != nil {
			return "", err
		}
		body = strings.ReplaceAll(body, heavyWorkRulePlaceholder, rule)
	}
	return strings.TrimSpace(body), nil
}

// HeavyWorkRule is the text telling an agent to read `molten resources --json` before it starts a background agent and to
// run heavy commands within what this computer takes (#2766).
func HeavyWorkRule() (string, error) {
	data, err := agentdocs.Files.ReadFile(agentdocs.HeavyWorkRuleFile)
	return strings.TrimSpace(string(data)), err
}

// SandboxRule is the text telling an agent what to do when its sandbox blocks the molten command (#989).
func SandboxRule() (string, error) {
	data, err := agentdocs.Files.ReadFile(agentdocs.SandboxRuleFile)
	return strings.TrimSpace(string(data)), err
}

// WorkFolderRule is the text telling an agent to keep what the developer may want to see again in the project's work
// folder, whose path `molten work path` prints (#2969).
func WorkFolderRule() (string, error) {
	data, err := agentdocs.Files.ReadFile(agentdocs.WorkFolderRuleFile)
	return strings.TrimSpace(string(data)), err
}

// BrowserCommands lists the commands of `molten browser`, one line each, written from the bindings of the molten-browser
// server's tools (pkg/molten/mcpbrowser): a tool that gains a command shows up in the mt-browser guide by itself, and the
// guide cannot name a flag the command does not have (#3044).
func BrowserCommands() (string, error) {
	var sb strings.Builder
	for _, b := range mcpbrowser.CliBindings() {
		if b.Existing || !strings.HasPrefix(b.Command, mcpbrowser.CliGroup+" ") {
			continue
		}
		fmt.Fprintf(&sb, "- `molten %s`: %s\n", mcpbrowser.CliSyntax(b), b.Short)
	}
	for _, only := range mcpbrowser.CliOnlyCommands() {
		fmt.Fprintf(&sb, "- `molten %s`: %s\n", mcpbrowser.CliOnlySyntax(only), only.Short)
	}
	return strings.TrimSpace(sb.String()), nil
}

// SfIdentityRule is the text telling an agent its SaaSFoundryAI identity (#2514); {{SF_AGENT_ID}} stays in it, for
// each agent's own id (withSfAgentId).
func SfIdentityRule() (string, error) {
	data, err := agentdocs.Files.ReadFile(agentdocs.SfIdentityRuleFile)
	return strings.TrimSpace(string(data)), err
}

// SfAgentId is the SaaSFoundryAI identity of the profile's agent, "" when it has none (the generic profile included).
func (p AgentProfile) SfAgentId() string {
	if p.Executable == "" {
		return ""
	}
	for _, kind := range AgentKinds {
		if slices.Contains(kind.Commands, p.Executable) {
			return SfAgentId(kind.Id)
		}
	}
	return ""
}

// withSfAgentId writes the identity into a guide: the agent's own id, else the command that prints it.
func withSfAgentId(body string, id string) string {
	text := "the id `molten agent identity` prints"
	if id != "" {
		text = "`" + id + "`"
	}
	return strings.ReplaceAll(body, sfAgentIdPlaceholder, text)
}

func expandGuideIncludes(body string) (string, error) {
	includes := []struct {
		placeholder string
		text        func() (string, error)
	}{
		{localCiRulePlaceholder, LocalCiRule},
		{heavyWorkRulePlaceholder, HeavyWorkRule},
		{sandboxRulePlaceholder, SandboxRule},
		{sfIdentityRulePlaceholder, SfIdentityRule},
		{workFolderRulePlaceholder, WorkFolderRule},
		{browserCommandsPlaceholder, BrowserCommands},
	}
	for _, inc := range includes {
		if !strings.Contains(body, inc.placeholder) {
			continue
		}
		text, err := inc.text()
		if err != nil {
			return "", err
		}
		body = strings.ReplaceAll(body, inc.placeholder, text)
	}
	return body, nil
}

// Path is where mt-morph goes; GuidePath where any guide goes.
func (p AgentProfile) Path(env AgentEnv) string {
	return p.path(env, AgentGuideName)
}

func (p AgentProfile) GuidePath(env AgentEnv, guide AgentGuide) string {
	return p.path(env, guide.Name)
}

func (p AgentProfile) Render(version string) (string, error) {
	return p.RenderGuide(AgentGuides[0], version)
}

func (p AgentProfile) RenderGuide(guide AgentGuide, version string) (string, error) {
	body, err := guideSource(guide)
	if err != nil {
		return "", err
	}
	return p.render(guide, withSfAgentId(FilterAgentBlocks(body, p.Id), p.SfAgentId()), agentMarker(guide.Name, version, p.Id)), nil
}

// A guide may hold text for some agents only (FR-MORPH-010: the Claude Code part exists for Claude Code alone), in
// blocks whose marker lines stand alone: `<!-- only:<agent> -->` … `<!-- /only -->` keeps the text for that agent,
// `<!-- not:<agent> -->` … `<!-- /not -->` for every other one. The marker lines never reach the output.
var agentBlockStartRegex = regexp.MustCompile(`^<!-- (only|not):([a-z0-9-]+) -->$`)

const agentBlockOnlyEnd = "<!-- /only -->"
const agentBlockNotEnd = "<!-- /not -->"

// GenericAgentId renders a guide for no agent in particular: the offline docs.
const GenericAgentId = "generic"

func FilterAgentBlocks(body string, agentId string) string {
	var sb strings.Builder
	keep := true
	for _, line := range strings.SplitAfter(body, "\n") {
		trimmed := strings.TrimSpace(line)
		if match := agentBlockStartRegex.FindStringSubmatch(trimmed); match != nil {
			keep = (match[1] == "only") == (match[2] == agentId)
			continue
		}
		if trimmed == agentBlockOnlyEnd || trimmed == agentBlockNotEnd {
			keep = true
			continue
		}
		if keep {
			sb.WriteString(line)
		}
	}
	return sb.String()
}

func (p AgentProfile) guideInvocation(guide AgentGuide, path string) string {
	invocation := strings.ReplaceAll(p.Invocation, "{name}", guide.Name)
	return strings.ReplaceAll(invocation, "<path>", path)
}

func (p AgentProfile) GuideStatus(env AgentEnv, guide AgentGuide) AgentGuideStatus {
	path := p.GuidePath(env, guide)
	status := AgentGuideStatus{Name: guide.Name, Path: path, Invocation: p.guideInvocation(guide, path)}
	data, err := os.ReadFile(path)
	if err != nil {
		return status
	}
	match := agentMarkerRegex.FindSubmatch(data)
	if match == nil || string(match[1]) != guide.Name {
		status.Foreign = true
		return status
	}
	status.Installed = true
	status.Version = string(match[2])
	return status
}

func (p AgentProfile) Status(env AgentEnv) AgentStatus {
	status := AgentStatus{Id: p.Id, Name: p.Name, Format: p.Format}
	for _, guide := range AgentGuides {
		status.Guides = append(status.Guides, p.GuideStatus(env, guide))
	}
	first := status.Guides[0]
	status.Path = first.Path
	status.Invocation = first.Invocation
	status.Installed = first.Installed
	status.Version = first.Version
	status.Foreign = first.Foreign
	status.Declined = IsAgentDeclined(env.DataDir, p.Id)
	return status
}

// NeedsInstall is true when a guide is missing or written for another version, or a retired guide molten wrote is
// still there. A path holding someone else's file never needs it: Install would skip it.
func (p AgentProfile) NeedsInstall(env AgentEnv, version string) bool {
	for _, guide := range AgentGuides {
		status := p.GuideStatus(env, guide)
		if !status.Foreign && (!status.Installed || status.Version != version) {
			return true
		}
	}
	return len(p.InstalledRetiredGuides(env)) > 0
}

func (p AgentProfile) installGuide(env AgentEnv, guide AgentGuide, version string) error {
	path := p.GuidePath(env, guide)
	if status := p.GuideStatus(env, guide); status.Foreign {
		return fmt.Errorf("%s exists and was not written by molten; move it away first", path)
	}
	content, err := p.RenderGuide(guide, version)
	if err != nil {
		return err
	}
	err = os.MkdirAll(filepath.Dir(path), 0755)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	err = os.WriteFile(tmp, []byte(content), 0644)
	if err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// InstalledRetiredGuides names the retired guides molten wrote for the agent, which Install will delete.
func (p AgentProfile) InstalledRetiredGuides(env AgentEnv) []string {
	var names []string
	for _, guide := range RetiredGuides {
		if p.GuideStatus(env, guide).Installed {
			names = append(names, guide.Name)
		}
	}
	return names
}

// RetiredGuideReplacement is the guide that took over from the retired one of that name, "" for any other name.
func RetiredGuideReplacement(name string) string {
	for _, guide := range RetiredGuides {
		if guide.Name == name {
			return guide.ReplacedBy
		}
	}
	return ""
}

// Install writes every guide for the agent and deletes the retired guides molten wrote; a guide whose path holds
// someone else's file is skipped and reported, and someone else's file at a retired guide's path is left alone.
func (p AgentProfile) Install(env AgentEnv, version string) (string, error) {
	var errs []error
	for _, guide := range AgentGuides {
		if err := p.installGuide(env, guide, version); err != nil {
			errs = append(errs, err)
		}
	}
	if err := p.removeRetiredGuides(env); err != nil {
		errs = append(errs, err)
	}
	return p.Path(env), errors.Join(errs...)
}

func (p AgentProfile) removeGuide(env AgentEnv, guide AgentGuide) (bool, error) {
	path := p.GuidePath(env, guide)
	status := p.GuideStatus(env, guide)
	if status.Foreign {
		return false, fmt.Errorf("%s was not written by molten; it is left alone", path)
	}
	if !status.Installed {
		return false, nil
	}
	if err := os.Remove(path); err != nil {
		return false, err
	}
	// A skill lives in its own folder: remove it too once empty.
	if p.Format == "skill" {
		os.Remove(filepath.Dir(path))
	}
	return true, nil
}

func (p AgentProfile) removeRetiredGuides(env AgentEnv) error {
	var errs []error
	for _, guide := range RetiredGuides {
		if !p.GuideStatus(env, guide).Installed {
			continue
		}
		if _, err := p.removeGuide(env, guide); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// Remove deletes every guide molten wrote for the agent; removed is true when one was there.
func (p AgentProfile) Remove(env AgentEnv) (string, bool, error) {
	var errs []error
	removed := false
	for _, guide := range AgentGuides {
		ok, err := p.removeGuide(env, guide)
		if err != nil {
			errs = append(errs, err)
		}
		removed = removed || ok
	}
	if len(p.InstalledRetiredGuides(env)) > 0 {
		removed = true
		if err := p.removeRetiredGuides(env); err != nil {
			errs = append(errs, err)
		}
	}
	return p.Path(env), removed, errors.Join(errs...)
}

// WriteDocs writes the embedded documentation into dir, replacing what a previous run left there.
func WriteDocs(dir string) error {
	return fs.WalkDir(agentdocs.Files, ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		target := filepath.Join(dir, filepath.FromSlash(path))
		if entry.IsDir() {
			return os.MkdirAll(target, 0755)
		}
		data, err := agentdocs.Files.ReadFile(path)
		if err != nil {
			return err
		}
		if slices.ContainsFunc(AgentGuides, func(guide AgentGuide) bool { return guide.File == path }) {
			expanded, err := expandGuideIncludes(string(data))
			if err != nil {
				return err
			}
			data = []byte(withSfAgentId(FilterAgentBlocks(strings.ReplaceAll(expanded, agentRequestPlaceholder, "(the user's request)"), GenericAgentId), ""))
		}
		return os.WriteFile(target, data, 0644)
	})
}

func DocsDir(dataDir string, version string) string {
	if version == "" {
		version = "dev"
	}
	return filepath.Join(dataDir, "molten", "docs", version)
}

// PruneDocs removes the documentation folders `molten docs` wrote for other versions: one folder per version would
// otherwise pile up with every update. Returns the folders removed.
func PruneDocs(dataDir string, keepDir string) ([]string, error) {
	parent := filepath.Dir(keepDir)
	if parent != filepath.Join(dataDir, "molten", "docs") {
		return nil, fmt.Errorf("%s is not a docs folder of %s", keepDir, dataDir)
	}
	entries, err := os.ReadDir(parent)
	if err != nil {
		return nil, err
	}
	var removed []string
	for _, entry := range entries {
		path := filepath.Join(parent, entry.Name())
		if !entry.IsDir() || path == keepDir {
			continue
		}
		if err := os.RemoveAll(path); err != nil {
			return removed, err
		}
		removed = append(removed, path)
	}
	return removed, nil
}
