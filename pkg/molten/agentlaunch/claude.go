// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenthook"
	"github.com/wavetermdev/waveterm/pkg/molten/agenttoolkit"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Claude Code at launch (DS-SHELL-047, DS-SHELL-048). `claude --settings <file>` applies above the user's, project and
// local settings and below managed settings; hook entries merge across levels and a handler defined in several files
// runs once; a single key such as statusLine is taken from the highest level that sets it
// (https://code.claude.com/docs/en/settings, /hooks). So the generated file holds the state hooks and the
// SessionStart hook of agent-states.md with their exact command strings (a pasted copy runs once), and a statusLine
// that runs the status line relay around the user's own status line command, read from their files: what Claude
// Code shows does not change. Nothing else is set.

const (
	ClaudeAgentId      = molten.AgentIdClaude
	claudeExecutable   = "claude"
	claudeSettingsFlag = "--settings"
	claudeFilePrefix   = "claude"
	// The file that also holds the user's own --settings (which may carry secrets: env, apiKeyHelper) is kept
	// for a shorter time (files.go).
	claudeFlagFilePrefix = "claude-flag"
	// A settings file larger than this is not read: it is taken as unreadable.
	maxSettingsBytes = 4 * 1024 * 1024
)

// Options that make a run that starts no session of this pane: version and help, a detached or desktop session, or
// a run meant to be minimal or without customizations. -p runs are integrated: they are the pane's agent too.
var claudePassThroughFlags = map[string]bool{
	"-v": true, "--version": true, "-h": true, "--help": true,
	"--bg": true, "--background": true, "--desktop": true,
	"--bare": true, "--safe-mode": true,
}

// Claude Code's subcommands (claude --help, 2.1.292): none starts a session in this pane.
var claudeSubcommands = map[string]bool{
	"agents": true, "attach": true, "auth": true, "auto-mode": true, "config": true, "doctor": true,
	"gateway": true, "import": true, "install": true, "logs": true, "mcp": true, "migrate-installer": true,
	"plugin": true, "plugins": true, "purge": true, "respawn": true, "rm": true, "setup-token": true,
	"stop": true, "kill": true, "ultrareview": true, "update": true, "upgrade": true,
}

type claudeAdapter struct{}

func (claudeAdapter) Id() string         { return ClaudeAgentId }
func (claudeAdapter) Executable() string { return claudeExecutable }

// InstallCommand: the vendor's script, as the onboarding catalog gives it (code.claude.com/docs/en/setup).
func (claudeAdapter) InstallCommand() string { return "curl -fsSL https://claude.ai/install.sh | bash" }

// PassThrough: a management option anywhere before "--", or a subcommand as the first word that is not an option.
// An option's value is never mistaken for a subcommand that changes anything: at worst a session gets no
// integration.
func (claudeAdapter) PassThrough(args []string) bool {
	sawWord := false
	for _, arg := range args {
		if arg == "--" {
			return false
		}
		if claudePassThroughFlags[arg] {
			return true
		}
		if strings.HasPrefix(arg, "-") || sawWord {
			continue
		}
		sawWord = true
		if claudeSubcommands[arg] {
			return true
		}
	}
	return false
}

// claudeArgs is what the plan reads of the user's arguments.
type claudeArgs struct {
	// rest: the arguments without the user's --settings, which the generated file takes in; at: where the last one
	// was in rest, so the generated one takes its place (a variadic option before it, such as --allowedTools, must
	// still end where it ended).
	rest       []string
	settings   string
	hasSetting bool
	at         int
	// sources: --setting-sources, nil when absent; restricted: --restricted ignores user, project and local files.
	sources    []string
	restricted bool
}

func parseClaudeArgs(args []string) claudeArgs {
	var rtn claudeArgs
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			rtn.rest = append(rtn.rest, args[i:]...)
			break
		}
		if value, ok := optionValue(args, &i, claudeSettingsFlag); ok {
			rtn.settings, rtn.hasSetting, rtn.at = value, true, len(rtn.rest)
			continue
		}
		rtn.rest = append(rtn.rest, arg)
		if arg == "--restricted" {
			rtn.restricted = true
		}
		if value, ok := strings.CutPrefix(arg, "--setting-sources="); ok {
			rtn.sources = splitSources(value)
		} else if arg == "--setting-sources" && i+1 < len(args) {
			rtn.sources = splitSources(args[i+1])
		}
	}
	return rtn
}

// optionValue reads `--name value` or `--name=value` at args[*i], moving *i past the value.
func optionValue(args []string, i *int, name string) (string, bool) {
	arg := args[*i]
	if value, ok := strings.CutPrefix(arg, name+"="); ok {
		return value, true
	}
	if arg != name || *i+1 >= len(args) {
		return "", false
	}
	*i++
	return args[*i], true
}

func splitSources(value string) []string {
	rtn := []string{}
	for _, s := range strings.Split(value, ",") {
		if s = strings.TrimSpace(s); s != "" {
			rtn = append(rtn, s)
		}
	}
	return rtn
}

// settingsSource is one settings document Claude Code applies, highest level first.
type settingsSource struct {
	display string
	keys    map[string]json.RawMessage
	// unreadable: the file exists but could not be read or parsed; raw: its text, searched for MoltenTerm's commands.
	unreadable bool
	raw        string
	// flag: the user's own --settings, which applies at the level of the file MoltenTerm passes.
	flag bool
}

func readSettingsSource(env molten.AgentEnv, path string) (settingsSource, bool) {
	src := settingsSource{display: molten.DisplayHomePath(env, path)}
	data, err := readBounded(path)
	if errors.Is(err, fs.ErrNotExist) {
		return src, false
	}
	if err != nil {
		src.unreadable = true
		return src, true
	}
	if err := json.Unmarshal(data, &src.keys); err != nil || src.keys == nil {
		src.unreadable, src.raw, src.keys = true, string(data), nil
	}
	return src, true
}

// readBounded reads a regular file of at most maxSettingsBytes: a FIFO or a device would block the launch.
func readBounded(path string) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%s is not a regular file", path)
	}
	if info.Size() > maxSettingsBytes {
		return nil, fmt.Errorf("%s is too large", path)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, maxSettingsBytes))
}

// readUserSettingsFlag reads the user's own --settings: a JSON object, inline or in a file.
func readUserSettingsFlag(value string, cwd string) (map[string]json.RawMessage, error) {
	data := []byte(value)
	if !strings.HasPrefix(strings.TrimSpace(value), "{") {
		path := value
		if !filepath.IsAbs(path) {
			path = filepath.Join(cwd, path)
		}
		read, err := readBounded(path)
		if err != nil {
			return nil, fmt.Errorf("your --settings %s could not be read: %w", value, err)
		}
		data = read
	}
	var keys map[string]json.RawMessage
	if err := json.Unmarshal(data, &keys); err != nil || keys == nil {
		return nil, fmt.Errorf("your --settings is not a JSON object")
	}
	return keys, nil
}

// claudeSources lists the settings of this run, highest level first: managed, the user's --settings, then the local,
// project and user files that --setting-sources and --restricted let Claude Code read.
func claudeSources(ctx LaunchContext, args claudeArgs, flag map[string]json.RawMessage) (settingsSource, []settingsSource) {
	managedPath := ctx.ManagedSettings
	if managedPath == "" {
		managedPath = molten.ClaudeManagedSettingsPath()
	}
	managed, _ := readSettingsSource(ctx.Env, managedPath)
	var rtn []settingsSource
	if flag != nil {
		rtn = append(rtn, settingsSource{display: "your --settings", keys: flag, flag: true})
	}
	if args.restricted {
		return managed, rtn
	}
	for _, f := range molten.ClaudeUserProjectLocalFiles(ctx.Env, ctx.Cwd) {
		if args.sources != nil && !slices.Contains(args.sources, f.Level) {
			continue
		}
		if src, ok := readSettingsSource(ctx.Env, f.Path); ok {
			rtn = append(rtn, src)
		}
	}
	return managed, rtn
}

type claudeHookCommands struct {
	Hooks map[string][]struct {
		Hooks []struct {
			Command string `json:"command"`
		} `json:"hooks"`
	} `json:"hooks"`
}

// hasHook tells whether a settings document already runs a matching command for an event. An unreadable file is
// searched as text, for any event: a doubt leaves MoltenTerm's copy out rather than running a hook twice.
func (s settingsSource) hasHook(event string, match func(string) bool) bool {
	if s.unreadable {
		return match(s.raw)
	}
	raw, ok := s.keys["hooks"]
	if !ok {
		return false
	}
	var parsed claudeHookCommands
	if json.Unmarshal([]byte(`{"hooks":`+string(raw)+`}`), &parsed) != nil {
		return match(string(raw))
	}
	for _, matcher := range parsed.Hooks[event] {
		for _, hook := range matcher.Hooks {
			if match(hook.Command) {
				return true
			}
		}
	}
	return false
}

func (s settingsSource) boolKey(key string) (bool, bool) {
	raw, ok := s.keys[key]
	if !ok {
		return false, false
	}
	var value bool
	if json.Unmarshal(raw, &value) != nil {
		return false, false
	}
	return value, true
}

// effectiveBool is a boolean key as Claude Code applies it: from the highest level that sets it.
func effectiveBool(managed settingsSource, sources []settingsSource, key string) (bool, string) {
	for _, s := range append([]settingsSource{managed}, sources...) {
		if value, ok := s.boolKey(key); ok {
			return value, s.display
		}
	}
	return false, ""
}

func hookWhere(sources []settingsSource, event string, match func(string) bool) string {
	for _, s := range sources {
		if s.hasHook(event, match) {
			return s.display
		}
	}
	return ""
}

type plannedHook struct {
	event   string
	matcher string
	command string
	// timeout in seconds, 0 for Claude Code's default.
	timeout int
	// ifRule: the handler's `if` (permission rule syntax), "" to run on every occurrence the matcher lets through.
	ifRule string
}

const coffeeApprovalName = "Coffee approvals"

var (
	coffeeApprovalPhrase = say(uimsg.Make("integration.name.coffeeapprovals"), coffeeApprovalName)
	sessionLinkName      = say(uimsg.Make("integration.name.sessionlink"), "Session link")
	reviewSessionReason  = say(uimsg.Make("integration.reason.reviewsession"), ReasonReviewSession)
)

func alreadyYours(where string) phrase {
	return say(uimsg.Make("integration.reason.alreadyyours", "where", where), "already yours, in "+where)
}

// planClaudeHooks adds the state hooks, the session link and the coffee approvals' PermissionRequest hook
// (FR-SHELL-063), except what the user's files already wire to MoltenTerm.
func planClaudeHooks(managed settingsSource, sources []settingsSource, review bool, plan *LaunchPlan) []plannedHook {
	if only, _ := managed.boolKey("allowManagedHooksOnly"); only {
		reason := say(uimsg.Make("integration.reason.managedhooksonly"), "your organization's managed settings allow only their own hooks")
		plan.Skipped = append(plan.Skipped,
			skippedItem(molten.IntegrationStateHooks, say(uimsg.Make("integration.name.statehooks"), "Agent state hooks"), reason),
			skippedItem(molten.IntegrationSession, sessionLinkName, reason),
			skippedItem(molten.IntegrationCoffeeApproval, coffeeApprovalPhrase, reason))
		return nil
	}
	hooks := planClaudeStateHooks(managed, sources, plan)
	if review {
		plan.Skipped = append(plan.Skipped, skippedItem(molten.IntegrationCoffeeApproval, coffeeApprovalPhrase, reviewSessionReason))
		return hooks
	}
	all := append([]settingsSource{managed}, sources...)
	if where := hookWhere(all, molten.ClaudePermissionHookEvent, molten.IsAgentPermissionHookCommand); where != "" {
		// The user's own copy answers the prompts just the same: the run is reported as covered, by their hook.
		plan.Added = append(plan.Added, addedItem(molten.IntegrationCoffeeApproval,
			say(uimsg.Make("integration.name.coffeeapprovalsyours", "where", where), coffeeApprovalName+" (your own hook, in "+where+")")))
		return hooks
	}
	plan.Added = append(plan.Added, addedItem(molten.IntegrationCoffeeApproval, coffeeApprovalPhrase))
	plan.HoldsApprovals = true
	return append(hooks, plannedHook{event: molten.ClaudePermissionHookEvent, command: molten.ClaudePermissionHookCommand, timeout: molten.ClaudePermissionHookTimeout})
}

// planClaudeStateHooks adds the hooks of agent-states.md, every one running `molten agent hook` (#988), except the
// events the user's files already wire to MoltenTerm. SessionStart is the session link too.
func planClaudeStateHooks(managed settingsSource, sources []settingsSource, plan *LaunchPlan) []plannedHook {
	all := append([]settingsSource{managed}, sources...)
	var hooks []plannedHook
	var added, skipped []string
	skippedIn := ""
	for _, h := range molten.AgentStateHooks(molten.AgentIdClaude) {
		if h.Event == molten.ClaudeSessionHookEvent {
			if where := hookWhere(all, h.Event, molten.IsAgentSessionHookCommand); where != "" {
				plan.Skipped = append(plan.Skipped, skippedItem(molten.IntegrationSession, sessionLinkName, alreadyYours(where)))
				continue
			}
			plan.Added = append(plan.Added, addedItem(molten.IntegrationSession, sessionLinkName))
			hooks = append(hooks, plannedHook{event: h.Event, command: h.Command})
			continue
		}
		covers := func(command string) bool { return molten.AgentStateHookCovers(molten.AgentIdClaude, h.Event, command) }
		if where := hookWhere(all, h.Event, covers); where != "" {
			skipped, skippedIn = append(skipped, h.Event), where
			continue
		}
		hooks = append(hooks, plannedHook{event: h.Event, matcher: h.Matcher, command: h.Command})
		added = append(added, h.Event)
	}
	// A tool that failed ran all the same: its request was allowed in the terminal, and nothing else may say so (#3203). The
	// hooks of agent-states.md do without it: they hold no request beside its dialog.
	if where := hookWhere(all, agenthook.HookEventPostToolUseFailed, molten.IsAgentHookCommand); where != "" {
		skipped, skippedIn = append(skipped, agenthook.HookEventPostToolUseFailed), where
	} else {
		hooks = append(hooks, plannedHook{event: agenthook.HookEventPostToolUseFailed, command: molten.ClaudeStateHookCommand})
		added = append(added, agenthook.HookEventPostToolUseFailed)
	}
	// A sub-agent's `molten agent plan` keeps to its own plan (#2585): only this hook tells it from its lead's. The same hook
	// runs the heavy commands through a heavy-work slot and names the sub-agent that runs them (#2772). Claude Code's `if` is
	// one rule, so there is one handler for each: a call that is neither starts no process. The handlers of the heavy
	// commands end with a comment that names their rule: Claude Code runs a handler declared twice once, and whether it
	// tells two by their command alone or by their `if` too is not something its documentation says, so no two of them
	// share a command line.
	if where := hookWhere(all, agenthook.HookEventPreToolUse, molten.IsAgentHookCommand); where != "" {
		skipped, skippedIn = append(skipped, agenthook.HookEventPreToolUse), where
	} else {
		hooks = append(hooks, plannedHook{event: agenthook.HookEventPreToolUse, matcher: agenthook.ClaudeBashTool,
			command: molten.ClaudeStateHookCommand, ifRule: agenthook.ClaudePlanHookIf})
		for _, rule := range agenthook.HeavyHookIfs() {
			hooks = append(hooks, plannedHook{event: agenthook.HookEventPreToolUse, matcher: agenthook.ClaudeBashTool,
				command: molten.ClaudeStateHookCommand + " # " + rule, ifRule: rule})
		}
		added = append(added, agenthook.HookEventPreToolUse)
	}
	if len(added) > 0 {
		plan.Added = append(plan.Added, addedItem(molten.IntegrationStateHooks, stateHooksPhrase(added)))
	}
	if len(skipped) > 0 {
		plan.Skipped = append(plan.Skipped, skippedItem(molten.IntegrationStateHooks, stateHooksPhrase(skipped), alreadyYours(skippedIn)))
	}
	return hooks
}

func stateHooksPhrase(events []string) phrase {
	list := strings.Join(events, ", ")
	return say(uimsg.Make("integration.name.statehooksof", "events", list), "Agent state hooks ("+list+")")
}

// planClaudeStatusLine returns the statusLine to set, or nil to leave the user's in effect. It is read from the
// highest level that sets one, the user's --settings included; the user's other fields (padding...) are kept.
func planClaudeStatusLine(managed settingsSource, sources []settingsSource, plan *LaunchPlan) map[string]any {
	const name = "Status line relay"
	skip := func(reason phrase) map[string]any {
		plan.Skipped = append(plan.Skipped, skippedItem(molten.IntegrationStatusLine, say(uimsg.Make("integration.name.statusline"), name), reason))
		return nil
	}
	if _, ok := managed.keys["statusLine"]; ok || (managed.unreadable && strings.Contains(managed.raw, "statusLine")) {
		return skip(say(uimsg.Make("integration.reason.managedstatusline"), "your organization's managed settings set the status line"))
	}
	var line map[string]any
	for _, s := range sources {
		if s.unreadable {
			return skip(say(uimsg.Make("integration.reason.statuslinefileunreadable", "where", s.display),
				s.display+" could not be read, so your status line could not be kept"))
		}
		raw, ok := s.keys["statusLine"]
		if !ok {
			continue
		}
		if json.Unmarshal(raw, &line) != nil || line == nil {
			return skip(say(uimsg.Make("integration.reason.statuslineunreadable", "where", s.display), "the status line in "+s.display+" could not be read"))
		}
		break
	}
	if line == nil {
		plan.Added = append(plan.Added, addedItem(molten.IntegrationStatusLine,
			say(uimsg.Make("integration.name.statuslinenone"), name+" (you have no status line: nothing is shown)")))
		return map[string]any{"type": "command", "command": molten.StatusLineRelayCommand("")}
	}
	command, _ := line["command"].(string)
	if line["type"] != "command" || strings.TrimSpace(command) == "" {
		return skip(say(uimsg.Make("integration.reason.statuslinenotcommand"), "your status line is not a command"))
	}
	if molten.IsStatusLineRelayCommand(command) {
		return skip(say(uimsg.Make("integration.reason.statuslinerelayed"), "your status line already runs it"))
	}
	rtn := map[string]any{}
	for k, v := range line {
		rtn[k] = v
	}
	rtn["command"] = molten.StatusLineRelayCommand(command)
	plan.Added = append(plan.Added, addedItem(molten.IntegrationStatusLine, say(uimsg.Make("integration.name.statuslinearound"), name+" around your status line")))
	return rtn
}

// Plan builds the run's settings and its --mcp-config (claudemcp.go). The user's own --settings is folded into the
// generated file (theirs win, hooks concatenated, their status line wrapped), since Claude Code takes one --settings.
func (claudeAdapter) Plan(ctx LaunchContext) (LaunchPlan, error) {
	var plan LaunchPlan
	args := parseClaudeArgs(ctx.Args)
	var flag map[string]json.RawMessage
	if args.hasSetting {
		var err error
		if flag, err = readUserSettingsFlag(args.settings, ctx.Cwd); err != nil {
			return plan, err
		}
	}
	managed, sources := claudeSources(ctx, args, flag)
	if off, where := effectiveBool(managed, sources, "disableAllHooks"); off {
		plan.setStepAside(say(uimsg.Make("integration.stepaside.disableallhooks", "where", where),
			"disableAllHooks is on in "+where+": Claude Code runs no hooks and no status line"))
		return plan, nil
	}
	plan.PromptEditor = claudeTakesEditor(ctx, managed, sources)
	hooks := planClaudeHooks(managed, sources, isReviewSession(ctx), &plan)
	ownSessionHookBudget(ctx, hooks)
	heldHookBudget(ctx, hooks, &plan)
	statusLine := planClaudeStatusLine(managed, sources, &plan)
	readRule := planClaudePictures(ctx, managed, &plan)
	hasSkill := func(name string) bool { return agenttoolkit.HasClaudeSkill(ctx.Env, ctx.Cwd, name) }
	off := planClaudeOff(ctx.Off, managed, sources, hasSkill, &plan)
	if len(hooks) > 0 || statusLine != nil || readRule != "" || !off.empty() {
		data, err := claudeSettingsJSON(flag, hooks, statusLine, readRule, off)
		if err != nil {
			return plan, err
		}
		prefix := claudeFilePrefix
		if flag != nil {
			prefix = claudeFlagFilePrefix
		}
		plan.Files = append(plan.Files, PlannedFile{Kind: FileSettings, Prefix: prefix, Data: data})
	}
	if mcp := planClaudeBrowser(ctx, managed, &plan); mcp != nil {
		plan.Files = append(plan.Files, PlannedFile{Kind: FileMcpConfig, Prefix: claudeMcpFilePrefix, Data: mcp})
	}
	if len(plan.Files) == 0 {
		return plan, nil
	}
	files := plan.Files
	plan.MakeArgs = func(paths []string) []string {
		return claudeFinalArgs(args, files, paths)
	}
	return plan, nil
}

// claudeFinalArgs places the generated files. --mcp-config takes several values (<configs...>) and Commander keeps
// reading them after `--mcp-config <path>` until the next option, so a prompt after it would be read as a config:
// it goes first in its `=` form, which takes exactly one value; repeated --mcp-config values add up, so the user's
// own still apply. The generated --settings takes the place of the user's (first when they passed none); with no
// generated settings, the user's own --settings is put back where it was.
func claudeFinalArgs(args claudeArgs, files []PlannedFile, paths []string) []string {
	rest, at := args.rest, args.at
	rtn := make([]string, 0, len(rest)+3)
	settings := ""
	if args.hasSetting {
		settings = args.settings
	}
	for i, f := range files {
		switch f.Kind {
		case FileMcpConfig:
			rtn = append(rtn, claudeMcpConfigFlag+"="+paths[i])
		case FileSettings:
			settings = paths[i]
		}
	}
	rtn = append(rtn, rest[:at]...)
	if settings != "" || args.hasSetting {
		rtn = append(rtn, claudeSettingsFlag, settings)
	}
	return append(rtn, rest[at:]...)
}

// claudeSettingsJSON writes the generated settings: the user's --settings keys, then the hooks appended to theirs
// per event, the status line, and the permission rule that lets the agent read its pictures (claudepictures.go), added
// to the rules they allow. off: the skills and the servers the developer turned off for this agent (turnedoff.go).
func claudeSettingsJSON(flag map[string]json.RawMessage, hooks []plannedHook, statusLine map[string]any, allowRule string, off claudeOff) ([]byte, error) {
	doc := map[string]any{}
	for k, v := range flag {
		doc[k] = v
	}
	if err := off.writeTo(doc, flag); err != nil {
		return nil, err
	}
	if allowRule != "" {
		permissions, err := claudePermissionsWith(flag["permissions"], allowRule)
		if err != nil {
			return nil, err
		}
		doc["permissions"] = permissions
	}
	if len(hooks) > 0 {
		events := map[string][]any{}
		if raw, ok := flag["hooks"]; ok {
			var theirs map[string][]json.RawMessage
			if err := json.Unmarshal(raw, &theirs); err != nil {
				return nil, fmt.Errorf("the hooks of your --settings could not be read")
			}
			for event, matchers := range theirs {
				for _, m := range matchers {
					events[event] = append(events[event], m)
				}
			}
		}
		for _, h := range hooks {
			handler := map[string]any{"type": "command", "command": h.command}
			if h.timeout > 0 {
				handler["timeout"] = h.timeout
			}
			if h.ifRule != "" {
				handler["if"] = h.ifRule
			}
			group := map[string]any{"hooks": []any{handler}}
			if h.matcher != "" {
				group["matcher"] = h.matcher
			}
			events[h.event] = append(events[h.event], group)
		}
		doc["hooks"] = events
	}
	if statusLine != nil {
		doc["statusLine"] = statusLine
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(doc); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
