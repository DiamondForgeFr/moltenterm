// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"path/filepath"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
)

// The options the developer started a running agent with (#3041). A restart types only the agent and its session
// (termupdate), so each of these is lost, and one that limits the agent (--disallowedTools, --sandbox read-only) would come
// back with more than it had: the developer is asked first, with these names.
//
// A value never leaves this file: it can hold a key (--settings, -c, --mcp-config). A name is shown only when it is one of
// the agent's own options below; anything else that looks like an option is counted, since it could be a value too.

// StartFlags is what a running agent's command line tells of the developer's own options.
type StartFlags struct {
	// Names: the options, each once, in their order, as the agent's help writes them.
	Names []string
	// Limits: those of Names that can limit what the agent may do.
	Limits []string
	// Others: how many more there are that MoltenTerm does not know.
	Others int
	// Unread: the command line could not be read, so nothing can be told of it.
	Unread bool
}

// Lost tells whether a restart that repeats none of them loses something.
func (f StartFlags) Lost() bool {
	return f.Unread || f.Others > 0 || len(f.Names) > 0
}

// Without leaves out the options that the new command line carries itself.
func (f StartFlags) Without(args []string) StartFlags {
	carried := func(name string) bool { return slices.Contains(args, name) }
	f.Names = slices.DeleteFunc(slices.Clone(f.Names), carried)
	f.Limits = slices.DeleteFunc(slices.Clone(f.Limits), carried)
	return f
}

// What follows an option.
const (
	takesNothing = iota
	takesValue
	// takesOptional: one value, unless another option comes next.
	takesOptional
	// takesMany: one value, then every word up to the next option.
	takesMany
)

type startOption struct {
	takes int
	// limits: it can limit what the agent may do; limitsAs, when there is one, tells it from the value.
	limits   bool
	limitsAs func(value string) bool
	// conversation: it names the conversation, which the restart resumes by itself.
	conversation bool
}

func valueOtherThan(widest string) func(string) bool {
	return func(value string) bool { return value != widest }
}

// Claude Code's options (claude --help, 2.1.358, and the few the documentation adds: /docs/en/cli-reference).
var claudeStartOptions = map[string]startOption{
	"--add-dir":                            {takes: takesMany},
	"--agent":                              {takes: takesValue, limits: true},
	"--agents":                             {takes: takesValue},
	"--allow-account-switch":               {conversation: true},
	"--allow-dangerously-skip-permissions": {},
	"--allowedTools":                       {takes: takesMany},
	"--allowed-tools":                      {takes: takesMany},
	"--append-system-prompt":               {takes: takesValue},
	"--append-system-prompt-file":          {takes: takesValue},
	"--autocompact":                        {takes: takesValue},
	"--ax-screen-reader":                   {},
	"--bare":                               {limits: true},
	"--betas":                              {takes: takesMany},
	"--brief":                              {},
	"--chrome":                             {},
	"-c":                                   {conversation: true},
	"--continue":                           {conversation: true},
	"--dangerously-skip-permissions":       {},
	"-d":                                   {takes: takesOptional},
	"--debug":                              {takes: takesOptional},
	"--debug-file":                         {takes: takesValue},
	"--disable-slash-commands":             {limits: true},
	"--disallowedTools":                    {takes: takesMany, limits: true},
	"--disallowed-tools":                   {takes: takesMany, limits: true},
	"--effort":                             {takes: takesValue},
	"--exclude-dynamic-system-prompt-sections": {},
	"--fallback-model":                         {takes: takesValue},
	"--file":                                   {takes: takesMany},
	"--fork-session":                           {conversation: true},
	"--from-pr":                                {takes: takesOptional, conversation: true},
	"--ide":                                    {},
	"--input-format":                           {takes: takesValue},
	"--json-schema":                            {takes: takesValue},
	"--max-budget-usd":                         {takes: takesValue, limits: true},
	"--max-turns":                              {takes: takesValue, limits: true},
	claudeMcpConfigFlag:                        {takes: takesMany},
	"--model":                                  {takes: takesValue},
	"-n":                                       {takes: takesValue},
	"--name":                                   {takes: takesValue},
	"--no-chrome":                              {limits: true},
	"--no-session-persistence":                 {},
	"--output-format":                          {takes: takesValue},
	"--permission-mode":                        {takes: takesValue, limits: true, limitsAs: valueOtherThan("bypassPermissions")},
	"--permission-prompt-tool":                 {takes: takesValue, limits: true},
	"--permission-prompts":                     {takes: takesValue, limits: true},
	"--plugin-dir":                             {takes: takesValue},
	"--plugin-url":                             {takes: takesValue},
	"-p":                                       {},
	"--print":                                  {},
	"--prompt-suggestions":                     {takes: takesOptional},
	"--remote-control":                         {takes: takesOptional},
	"--remote-control-session-name-prefix":     {takes: takesValue},
	"--restricted":                             {limits: true},
	"-r":                                       {takes: takesOptional, conversation: true},
	"--resume":                                 {takes: takesOptional, conversation: true},
	"--safe-mode":                              {limits: true},
	"--session-id":                             {takes: takesValue, conversation: true},
	"--setting-sources":                        {takes: takesValue, limits: true},
	claudeSettingsFlag:                         {takes: takesValue, limits: true},
	"--strict-mcp-config":                      {limits: true},
	"--system-prompt":                          {takes: takesValue},
	"--system-prompt-file":                     {takes: takesValue},
	"--system-prompt-snapshot":                 {takes: takesValue},
	"--teleport":                               {takes: takesOptional, conversation: true},
	"--tmux":                                   {},
	"--tools":                                  {takes: takesMany, limits: true},
	"--verbose":                                {},
	"-w":                                       {takes: takesOptional},
	"--worktree":                               {takes: takesOptional},
}

// Codex's options (codex --help and codex resume --help).
var codexStartOptions = map[string]startOption{
	codexConfigFlag:             {takes: takesValue, limits: true, limitsAs: codexConfigLimits},
	codexConfigLong:             {takes: takesValue, limits: true, limitsAs: codexConfigLimits},
	"--add-dir":                 {takes: takesValue},
	"--all":                     {conversation: true},
	"--approve-for-me":          {limits: true},
	"-a":                        {takes: takesValue, limits: true, limitsAs: valueOtherThan("never")},
	"--ask-for-approval":        {takes: takesValue, limits: true, limitsAs: valueOtherThan("never")},
	"-C":                        {takes: takesValue},
	"--cd":                      {takes: takesValue},
	"--disable":                 {takes: takesValue, limits: true},
	"--enable":                  {takes: takesValue},
	"--full-auto":               {limits: true},
	"-i":                        {takes: takesMany},
	"--image":                   {takes: takesMany},
	"--include-non-interactive": {conversation: true},
	"--last":                    {conversation: true},
	"--local-provider":          {takes: takesValue},
	"-m":                        {takes: takesValue},
	"--model":                   {takes: takesValue},
	"--no-alt-screen":           {},
	"--no-daemon":               {},
	"--oss":                     {},
	codexProfile:                {takes: takesValue, limits: true},
	codexProfileLng:             {takes: takesValue, limits: true},
	"--remote":                  {takes: takesValue},
	"--remote-auth-token-env":   {takes: takesValue},
	"-s":                        {takes: takesValue, limits: true, limitsAs: valueOtherThan("danger-full-access")},
	"--sandbox":                 {takes: takesValue, limits: true, limitsAs: valueOtherThan("danger-full-access")},
	"--search":                  {},
	"--strict-config":           {},
	"--worktree":                {},
	"--yolo":                    {},
	"--dangerously-bypass-approvals-and-sandbox": {},
	"--dangerously-bypass-hook-trust":            {},
}

// Kimi Code's options (kimi --help).
var kimiStartOptions = map[string]startOption{
	"--add-dir":       {takes: takesValue},
	"--agent":         {takes: takesValue, limits: true},
	"--agent-file":    {takes: takesValue, limits: true},
	"--auto":          {},
	"-c":              {conversation: true},
	"--continue":      {conversation: true},
	"--file":          {takes: takesValue},
	"-m":              {takes: takesValue},
	"--model":         {takes: takesValue},
	"--output-format": {takes: takesValue},
	"--plan":          {limits: true},
	"-p":              {takes: takesOptional},
	"--prompt":        {takes: takesOptional},
	"-S":              {takes: takesOptional, conversation: true},
	"--session":       {takes: takesOptional, conversation: true},
	"--skills-dir":    {takes: takesValue, limits: true},
	"--stdin":         {},
	"-y":              {},
	"--yolo":          {},
}

var startOptions = map[string]map[string]startOption{
	ClaudeAgentId:      claudeStartOptions,
	CodexAgentId:       codexStartOptions,
	molten.AgentIdKimi: kimiStartOptions,
}

// Codex's keys that only change its model, its words or its screen. Any other key a -c sets may limit it (sandbox_mode,
// approval_policy, a server turned off).
var codexHarmlessKeys = map[string]bool{
	"model": true, "model_provider": true, "model_reasoning_effort": true, "model_reasoning_summary": true,
	"model_verbosity": true, "personality": true, "review_model": true, "service_tier": true, "file_opener": true,
	codexTuiKey: true, codexNotifyKey: true,
}

func codexConfigLimits(value string) bool {
	key, _, _ := strings.Cut(value, "=")
	first, _, _ := strings.Cut(normalizeTomlKey(key), ".")
	return !codexHarmlessKeys[first]
}

// ReadStartFlags reads the developer's options in a running agent's command line: exe is the program that runs, argv its
// arguments, its own name first. What MoltenTerm's launcher added is left out: the restart goes through it again. launched:
// the launcher reported that it added something to this run, so a command line that shows none of it is not the one the
// agent was started with.
func ReadStartFlags(agent string, exe string, argv []string, launched bool) StartFlags {
	args, ok := argsAfterProgram(exe, argv)
	if !ok {
		return StartFlags{Unread: true}
	}
	switch agent {
	case ClaudeAgentId:
		if launched && !slices.ContainsFunc(flagValues(args, claudeSettingsFlag, claudeMcpConfigFlag), isLaunchFile) {
			return StartFlags{Unread: true}
		}
	case CodexAgentId:
		own := codexLauncherArgs(args)
		if launched && own == 0 {
			return StartFlags{Unread: true}
		}
		args = args[own:]
	}
	var rtn StartFlags
	table := startOptions[agent]
	for i := 0; i < len(args); i++ {
		if args[i] == "--" {
			break
		}
		if !isOption(args[i]) {
			continue
		}
		name, value, option, known := takeOption(table, args, &i)
		if !known {
			rtn.Others++
			continue
		}
		if option.conversation || (agent == ClaudeAgentId && claudeLauncherOption(name, value)) {
			continue
		}
		rtn.Names = appendNew(rtn.Names, name)
		if option.limits && (option.limitsAs == nil || option.limitsAs(value)) {
			rtn.Limits = appendNew(rtn.Limits, name)
		}
	}
	return rtn
}

func appendNew(names []string, name string) []string {
	if slices.Contains(names, name) {
		return names
	}
	return append(names, name)
}

func isOption(arg string) bool {
	return len(arg) > 1 && arg[0] == '-'
}

// takeOption reads the option at args[*i] and moves *i past its values.
func takeOption(table map[string]startOption, args []string, i *int) (string, string, startOption, bool) {
	arg := args[*i]
	name, value, attached := strings.Cut(arg, "=")
	option, known := table[name]
	if !known && len(arg) > 2 && !strings.HasPrefix(arg, "--") {
		// -sread-only: a short option with its value attached.
		if short, ok := table[arg[:2]]; ok && short.takes != takesNothing {
			return arg[:2], strings.TrimPrefix(arg[2:], "="), short, true
		}
	}
	if !known || attached || option.takes == takesNothing || *i+1 >= len(args) {
		return name, value, option, known
	}
	if option.takes == takesOptional && isOption(args[*i+1]) {
		return name, "", option, true
	}
	*i++
	value = args[*i]
	for option.takes == takesMany && *i+1 < len(args) && !isOption(args[*i+1]) {
		*i++
	}
	return name, value, option, true
}

// argsAfterProgram is what follows the program in argv: its own name, or a runtime and the script it runs (node cli.js). A
// program that renamed itself wrote over its arguments: they read as blanks, or the runtime's name is gone from them.
func argsAfterProgram(exe string, argv []string) ([]string, bool) {
	if len(argv) == 0 || argv[0] == "" || argv[len(argv)-1] == "" {
		return nil, false
	}
	if !molten.IsAgentRuntime(argv[0]) {
		return argv[1:], !molten.IsAgentRuntime(exe)
	}
	for i := 1; i < len(argv); i++ {
		if !isOption(argv[i]) {
			return argv[i+1:], true
		}
	}
	return nil, false
}

// claudeLauncherOption tells the launcher's own files from the developer's. The settings file that also holds the
// developer's --settings is his too: the restart makes one without it.
func claudeLauncherOption(name string, value string) bool {
	if (name != claudeSettingsFlag && name != claudeMcpConfigFlag) || !isLaunchFile(value) {
		return false
	}
	return !strings.HasPrefix(filepath.Base(value), claudeFlagFilePrefix+"-")
}

// codexLauncherArgs is how many arguments at the start are the launcher's own. It writes them all before the developer's
// (codexAdapter.Plan), and only some have a value that nobody else would write: the ones that a developer could also write
// (a server or a skill turned off) count when they come before those, never after.
func codexLauncherArgs(args []string) int {
	end := 0
	for i := 0; i+1 < len(args) && args[i] == codexConfigFlag; i += 2 {
		key, value, _ := strings.Cut(args[i+1], "=")
		browser := codexMcpServersKey + "." + mcpbrowser.ServerName
		switch {
		case key == browser+".args" || key == browser+".env_vars",
			key == codexNotifyKey && strings.Contains(value, `"agent","notify"`),
			strings.HasPrefix(key, codexHooksKey+".") && codexLauncherHook(value),
			slices.Contains(codexNotificationOverrides(), args[i+1]):
			end = i + 2
		case end == 0 && (key == codexMcpServersKey || key == codexPluginsKey || key == codexSkillsConfigKey || key == browser+".command"):
		default:
			return end
		}
	}
	return end
}

func codexLauncherHook(value string) bool {
	return strings.Contains(value, tomlString(molten.CodexStateHookCommand)) || strings.Contains(value, tomlString(molten.CodexPermissionHookCommand))
}
