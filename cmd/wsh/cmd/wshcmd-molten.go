// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The molten command (FR-MORPH-005, DS-MORPH-004). The mod host runs in each tab's renderer, so molten asks the tab
// it runs in. It sends plain command names over the tab route instead of declaring RPC types in pkg/wshrpc, the
// package upstream changes most. File changes (new, enable, disable, remove) are made here, then announced to every
// tab on the event bus.

package cmd

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlaunch"
	"github.com/wavetermdev/waveterm/pkg/molten/agentparts"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshrpc/wshclient"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

const MoltenProgramName = "molten"

// must match the constants in frontend/molten/molten-start.ts
const (
	MoltenModListRpcCommand     = "moltenmodlist"
	MoltenModValidateRpcCommand = "moltenmodvalidate"
	MoltenRunRpcCommand         = "moltenrun"
	MoltenTrustPromptRpcCommand = "moltentrustprompt"
	MoltenModsChangedEvent      = "molten:modschanged"
)

const MoltenRpcTimeoutMs = 5000
const MoltenRunDefaultTimeoutSec = 60
const MoltenMaxStdinBytes = 1 << 20

// must match MoltenTrustTimeoutMs in frontend/molten/molten-trust.tsx; molten waits a little longer than the prompt
const MoltenTrustTimeoutMs = 5 * 60 * 1000
const MoltenTrustRpcTimeoutMs = MoltenTrustTimeoutMs + 10*1000

const (
	MoltenTrustAnswerTrusted  = "trusted"
	MoltenTrustAnswerDeclined = "declined"
	MoltenTrustAnswerTimeout  = "timeout"
	// What `molten mod enable` reports for a data-only mod, which asks for no trust (FR-I18N-002).
	MoltenTrustDataOnly = "data"
	// What `molten mod untrust --json` reports: the mod holds no trust any more, whether or not it did before.
	MoltenTrustNone = "none"
	// What `molten mod enable` reports when only the Claude Code part was asked about (FR-MORPH-010).
	MoltenTrustAnswerPartTrusted  = "part-trusted"
	MoltenTrustAnswerPartDeclined = "part-declined"
)

type MoltenModStatus struct {
	Id       string   `json:"id"`
	Name     string   `json:"name,omitempty"`
	Version  string   `json:"version,omitempty"`
	Path     string   `json:"path"`
	State    string   `json:"state"`
	Error    string   `json:"error,omitempty"`
	Commands []string `json:"commands"`
	Builtin  bool     `json:"builtin,omitempty"`
	// Keeps its timers running while its tab view is hidden (FR-PERF-014).
	Background bool            `json:"background,omitempty"`
	Usage      *MoltenModUsage `json:"usage,omitempty"`
	// A data-only mod and the language codes it gives (FR-I18N-002); what loading ignored.
	DataOnly  bool     `json:"dataonly,omitempty"`
	Languages []string `json:"languages,omitempty"`
	Warnings  []string `json:"warnings,omitempty"`
	// Whether the user trusted the mod's code, and when (FR-MORPH-004); absent for a mod that needs no trust.
	Trusted   *bool  `json:"trusted,omitempty"`
	TrustedAt string `json:"trustedat,omitempty"`
	// Filled by molten from the files, not by the tab: the agent parts the mod carries (FR-MORPH-010).
	Agents map[string]MoltenPartStatus `json:"agents,omitempty"`
}

// What a mod costs in the tab that answered, against its budget (FR-PERF-014); must match MoltenModUsage in
// frontend/molten/molten-budget.ts.
type MoltenModUsage struct {
	ActivateMs float64  `json:"activatems"`
	ScriptMs   float64  `json:"scriptms"`
	CpuPct     float64  `json:"cpupct"`
	Timers     int      `json:"timers"`
	HeapMB     *float64 `json:"heapmb"`
	Over       bool     `json:"over"`
	Reason     string   `json:"reason,omitempty"`
}

type MoltenCommandInfo struct {
	Name        string `json:"name"`
	ModId       string `json:"modid"`
	Description string `json:"description"`
}

type MoltenModList struct {
	ApiVersions []int               `json:"apiversions"`
	SafeMode    bool                `json:"safemode"`
	ModsDir     string              `json:"modsdir"`
	Mods        []MoltenModStatus   `json:"mods"`
	Commands    []MoltenCommandInfo `json:"commands"`
}

type MoltenRunRequest struct {
	Command string   `json:"command"`
	Args    []string `json:"args"`
	Stdin   string   `json:"stdin,omitempty"`
	BlockId string   `json:"blockid,omitempty"`
}

type MoltenRunResult struct {
	Found    bool     `json:"found"`
	Output   string   `json:"output,omitempty"`
	ExitCode int      `json:"exitcode"`
	Error    string   `json:"error,omitempty"`
	Commands []string `json:"commands,omitempty"`
}

// must match MoltenValidationProblem in frontend/molten/molten-validate.ts; a warning never fails validation
const MoltenSeverityWarning = "warning"

type MoltenValidationProblem struct {
	File     string `json:"file"`
	Line     int    `json:"line,omitempty"`
	Column   int    `json:"column,omitempty"`
	Message  string `json:"message"`
	Severity string `json:"severity,omitempty"`
}

type MoltenAgentPartInfo struct {
	Folder        string `json:"folder"`
	Path          string `json:"path"`
	TargetVersion string `json:"targetversion"`
}

type MoltenValidationResult struct {
	Id       string                         `json:"id"`
	Ok       bool                           `json:"ok"`
	Problems []MoltenValidationProblem      `json:"problems"`
	Agents   map[string]MoltenAgentPartInfo `json:"agents,omitempty"`
}

type MoltenValidateResponse struct {
	Results []MoltenValidationResult `json:"results"`
}

type MoltenModChange struct {
	Id      string `json:"id"`
	Action  string `json:"action"`
	Changed bool   `json:"changed"`
	Path    string `json:"path,omitempty"`
	Trust   string `json:"trust,omitempty"`
	// What the change did to the mod's Claude Code part (FR-MORPH-010), when it did something.
	ClaudeCode *MoltenClaudeCodeNote `json:"claudecode,omitempty"`
}

type MoltenTrustPromptResult struct {
	Answer string `json:"answer"`
}

var moltenJson bool
var moltenNewName string
var moltenNewDescription string
var moltenNewClaudeCode bool
var moltenNewClaudeCodeVersion string

var moltenCmd = &cobra.Command{
	Use:   "molten [command] [args...]",
	Short: "manage MoltenTerm mods and run the commands they provide",
	// Flags after a mod command belong to that command, so molten parses its own options by hand
	// (moltenParseRunOptions).
	DisableFlagParsing: true,
	Args:               cobra.ArbitraryArgs,
}

var moltenHelpCmd = &cobra.Command{
	Use:     "help",
	Short:   "list the built-in commands and the commands of the enabled mods",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenHelpRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenUndoCmd = &cobra.Command{
	Use:     "undo",
	Short:   "restore the mods as they were before the last change; repeat to keep going back",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenUndoRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenHistoryCmd = &cobra.Command{
	Use:     "history",
	Short:   "list the recorded changes to the mods",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenHistoryRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenAgentYes bool

var moltenAgentCmd = &cobra.Command{
	Use:   "agent",
	Short: "the molten guides (/mt-morph, /mt-pipeline, /mt-bug, /mt-browser), installed at start for every coding agent found",
	Args:  cobra.ArbitraryArgs,
	RunE:  moltenAgentRun,
}

var moltenAgentListCmd = &cobra.Command{
	Use:     "list",
	Short:   "list the agents running now by first name (--active for those only), then the coding agents: installed, version, briefing, models and capabilities, and where the molten guides are installed; --features prints which MoltenTerm feature works with which agent",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenAgentListRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenAgentInstallCmd = &cobra.Command{
	Use:     "install <agent>",
	Short:   "install /mt-morph, /mt-pipeline, /mt-bug and /mt-browser for a coding agent (at user level)",
	Args:    cobra.ExactArgs(1),
	RunE:    moltenWrap(moltenAgentInstallRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenAgentRemoveCmd = &cobra.Command{
	Use:     "remove <agent>",
	Short:   "remove the molten guides from a coding agent, and stop installing them at start",
	Args:    cobra.ExactArgs(1),
	RunE:    moltenWrap(moltenAgentRemoveRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenDocsCmd = &cobra.Command{
	Use:     "docs",
	Short:   "write the offline mod documentation of this version and print its folder",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenDocsRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenModCmd = &cobra.Command{
	Use:   "mod",
	Short: "manage mods",
	Args:  cobra.ArbitraryArgs,
	RunE:  moltenModRun,
}

var moltenModNewCmd = &cobra.Command{
	Use:     "new <id>",
	Short:   "create a mod from a template (disabled until enabled)",
	Args:    cobra.ExactArgs(1),
	RunE:    moltenWrap(moltenModNewRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenModListCmd = &cobra.Command{
	Use:     "list",
	Short:   "list the mods of this tab and their state",
	Args:    cobra.NoArgs,
	RunE:    moltenWrap(moltenModListRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenModValidateCmd = &cobra.Command{
	Use:     "validate [id...]",
	Short:   "check mods without running them (all mods when no id is given)",
	RunE:    moltenWrap(moltenModValidateRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenModEnableCmd = &cobra.Command{
	Use:     "enable <id>",
	Short:   "enable a mod in every tab (asks you to trust it first)",
	Args:    cobra.ExactArgs(1),
	RunE:    moltenWrap(func(cmd *cobra.Command, args []string) error { return moltenModToggle(args[0], true) }),
	PreRunE: preRunSetupRpcClient,
}

var moltenModDisableCmd = &cobra.Command{
	Use:     "disable <id>",
	Short:   "disable a mod in every tab",
	Args:    cobra.ExactArgs(1),
	RunE:    moltenWrap(func(cmd *cobra.Command, args []string) error { return moltenModToggle(args[0], false) }),
	PreRunE: preRunSetupRpcClient,
}

var moltenModUntrustCmd = &cobra.Command{
	Use:     "untrust <id>",
	Short:   "stop a mod in every tab and forget that you trusted it",
	Args:    cobra.ExactArgs(1),
	RunE:    moltenWrap(moltenModUntrustRun),
	PreRunE: preRunSetupRpcClient,
}

var moltenModRemoveCmd = &cobra.Command{
	Use:     "remove <id>",
	Short:   "disable a mod and move its folder to the trash",
	Args:    cobra.ExactArgs(1),
	RunE:    moltenWrap(moltenModRemoveRun),
	PreRunE: preRunSetupRpcClient,
}

func init() {
	// Installed as a link to wsh named molten (pkg/util/shellutil/moltenterm_molten.go): `molten x` runs as
	// `wsh molten x`.
	os.Args = moltenRewriteArgs(os.Args)
	// Set here, not in the literal: moltenRootRun looks up moltenCmd's subcommands, which would be an init cycle.
	moltenCmd.RunE = moltenRootRun

	moltenAgentInstallCmd.Flags().BoolVarP(&moltenAgentYes, "yes", "y", false, "write without asking")
	for _, cmd := range []*cobra.Command{moltenAgentListCmd, moltenAgentInstallCmd, moltenAgentRemoveCmd, moltenDocsCmd,
		moltenHelpCmd, moltenUndoCmd, moltenHistoryCmd, moltenModNewCmd, moltenModListCmd, moltenModValidateCmd,
		moltenModEnableCmd, moltenModDisableCmd, moltenModUntrustCmd, moltenModRemoveCmd} {
		cmd.Flags().BoolVar(&moltenJson, "json", false, "print the result as JSON")
	}
	moltenModNewCmd.Flags().StringVar(&moltenNewName, "name", "", "name shown to the user (default: the id)")
	moltenModNewCmd.Flags().StringVar(&moltenNewDescription, "description", "", "one sentence describing the mod")
	moltenModNewCmd.Flags().BoolVar(&moltenNewClaudeCode, "claude-code", false, "also create a Claude Code part (agents/claude-code/), which runs inside Claude Code")
	moltenModNewCmd.Flags().StringVar(&moltenNewClaudeCodeVersion, "claude-code-version", "", "the Claude Code version the part targets (default: claude --version)")
	rootCmd.AddCommand(moltenCmd)
	moltenCmd.AddCommand(moltenHelpCmd)
	moltenCmd.AddCommand(moltenUndoCmd)
	moltenCmd.AddCommand(moltenDocsCmd)
	moltenCmd.AddCommand(moltenAgentCmd)
	moltenAgentCmd.AddCommand(moltenAgentListCmd)
	moltenAgentCmd.AddCommand(moltenAgentInstallCmd)
	moltenAgentCmd.AddCommand(moltenAgentRemoveCmd)
	moltenCmd.AddCommand(moltenHistoryCmd)
	moltenCmd.AddCommand(moltenModCmd)
	for _, cmd := range []*cobra.Command{moltenModNewCmd, moltenModListCmd, moltenModValidateCmd, moltenModEnableCmd,
		moltenModDisableCmd, moltenModUntrustCmd, moltenModRemoveCmd} {
		moltenModCmd.AddCommand(cmd)
	}
}

func moltenRewriteArgs(args []string) []string {
	if len(args) == 0 {
		return args
	}
	// Both separators: the name is checked the same way whatever the OS the tests run on.
	base := args[0][strings.LastIndexAny(args[0], `/\`)+1:]
	base = strings.TrimSuffix(base, ".exe")
	if base == MoltenOpenProgramName {
		return moltenBrowserEnvArgs(args)
	}
	if agenteditor.IsHelper(base) {
		return moltenEditorArgs(args)
	}
	if shim := moltenOpenerShimArgs(args, base); shim != nil {
		return shim
	}
	if adapter := agentlaunch.AdapterForProgram(strings.TrimSuffix(strings.ToLower(base), ".exe")); adapter != nil {
		return moltenAgentLaunchArgs(args, adapter.Id())
	}
	if shim := moltenSleepShimArgs(args, base); shim != nil {
		return shim
	}
	if base != MoltenProgramName {
		return args
	}
	rtn := []string{args[0], MoltenProgramName}
	return append(rtn, args[1:]...)
}

// Every molten command fails the same way: a non-zero exit code and the error on stderr, as JSON with --json.
func moltenWrap(fn func(cmd *cobra.Command, args []string) error) func(cmd *cobra.Command, args []string) error {
	return func(cmd *cobra.Command, args []string) error {
		err := fn(cmd, args)
		sendActivity("molten", err == nil)
		if err == nil {
			return nil
		}
		moltenReportError(err)
		return nil
	}
}

func moltenReportError(err error) {
	if WshExitCode == 0 {
		WshExitCode = 1
	}
	if moltenJson {
		out, _ := json.Marshal(map[string]string{"error": err.Error()})
		WriteStderr("%s\n", out)
		return
	}
	WriteStderr("molten: %v\n", err)
}

func moltenWriteJson(value any) error {
	out, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	WriteStdout("%s\n", out)
	return nil
}

func moltenTabRequest(command string, data any, timeoutMs int, out any) error {
	tabId := getTabIdFromEnv()
	if tabId == "" {
		return fmt.Errorf("molten must run in a MoltenTerm terminal (WAVETERM_TABID is not set)")
	}
	resp, err := RpcClient.SendRpcRequest(command, data, &wshrpc.RpcOpts{
		Route:   wshutil.MakeTabRouteId(tabId),
		Timeout: int64(timeoutMs),
	})
	if err != nil {
		return fmt.Errorf("asking this tab (%s): %w", command, err)
	}
	if resp == nil {
		return fmt.Errorf("this tab did not answer: its mod host has not started")
	}
	err = utilfn.ReUnmarshal(out, resp)
	if err != nil {
		return fmt.Errorf("reading the answer of this tab: %w", err)
	}
	return nil
}

func moltenGetModList() (*MoltenModList, error) {
	var list MoltenModList
	err := moltenTabRequest(MoltenModListRpcCommand, nil, MoltenRpcTimeoutMs, &list)
	if err != nil {
		return nil, err
	}
	return &list, nil
}

func moltenGetPath(pathType string) (string, error) {
	path, err := wshclient.PathCommand(RpcClient, wshrpc.PathCommandData{PathType: pathType, TabId: getTabIdFromEnv()}, nil)
	if err != nil {
		return "", fmt.Errorf("getting the %s directory: %w", pathType, err)
	}
	return path, nil
}

func moltenAnnounceChange(ids ...string) {
	event := wps.WaveEvent{
		Event: MoltenModsChangedEvent,
		Data:  map[string]any{"ids": ids},
	}
	err := wshclient.EventPublishCommand(RpcClient, event, &wshrpc.RpcOpts{NoResponse: true})
	if err != nil {
		WriteStderr("molten: the change is saved but the open tabs were not told (%v)\n", err)
	}
}

// Without RunE, cobra answers an unknown subcommand with its help and exit code 0; agents need a failure.
func moltenModRun(cmd *cobra.Command, args []string) error {
	if len(args) == 0 {
		return cmd.Help()
	}
	moltenReportError(fmt.Errorf("unknown mod subcommand %q (see molten help)", args[0]))
	return nil
}

func moltenModListRun(cmd *cobra.Command, args []string) error {
	list, err := moltenGetModList()
	if err != nil {
		return err
	}
	configDir, err := moltenGetPath("config")
	if err != nil {
		return err
	}
	dataDir, err := moltenGetPath("data")
	if err != nil {
		return err
	}
	moltenAddPartStates(list, configDir, dataDir)
	if moltenJson {
		return moltenWriteJson(list)
	}
	WriteStdout("%s", formatMoltenModList(list))
	for _, mod := range list.Mods {
		if mod.Agents[agentparts.AgentClaudeCode].State == agentparts.PartStateActive {
			for _, warning := range moltenPartWarnings(dataDir, list.SafeMode) {
				WriteStderr("molten: warning: %s\n", warning)
			}
			break
		}
	}
	return nil
}

// The tab knows the MoltenTerm part of each mod; the Claude Code part is read from the files, as wavesrv reads them.
func moltenAddPartStates(list *MoltenModList, configDir string, dataDir string) {
	states, err := agentparts.PartStates(configDir, dataDir, list.SafeMode)
	if err != nil {
		return
	}
	for i := range list.Mods {
		for _, state := range states {
			if state.Id != list.Mods[i].Id || list.Mods[i].Builtin {
				continue
			}
			status := MoltenPartStatus{State: state.State, Reason: state.Reason, Folder: state.Folder, TargetVersion: state.TargetVersion}
			if runtime.GOOS == "windows" {
				status = MoltenPartStatus{State: "unsupported", Reason: "Claude Code parts do not load on Windows in this version", Folder: state.Folder, TargetVersion: state.TargetVersion}
			}
			list.Mods[i].Agents = map[string]MoltenPartStatus{agentparts.AgentClaudeCode: status}
		}
	}
}

func formatMoltenPartLine(id string, status MoltenPartStatus) string {
	line := "  " + id + ": " + status.State
	if status.Reason != "" && status.State != agentparts.PartStateActive {
		line += ": " + strings.ReplaceAll(status.Reason, "\n", " ")
	}
	if status.TargetVersion != "" {
		line += fmt.Sprintf(" (targets %s)", status.TargetVersion)
	}
	return line + "\n"
}

// Idle CPU of a running mod in the tab that answered; "-" for a mod that does not run there.
func formatMoltenModCpu(usage *MoltenModUsage) string {
	if usage == nil {
		return "-"
	}
	text := strconv.FormatFloat(usage.CpuPct, 'f', 1, 64) + "%"
	if usage.Over {
		text += " (over budget)"
	}
	return text
}

func formatMoltenModList(list *MoltenModList) string {
	var sb strings.Builder
	if list.SafeMode {
		sb.WriteString("safe mode: no mod is loaded, and no Claude Code part\n")
	}
	if len(list.Mods) == 0 {
		fmt.Fprintf(&sb, "no mods in %s\n", list.ModsDir)
		return sb.String()
	}
	tw := tabwriter.NewWriter(&sb, 0, 0, 2, ' ', 0)
	fmt.Fprintf(tw, "ID\tSTATE\tVERSION\tCOMMANDS\tCPU\tERROR\n")
	for _, mod := range list.Mods {
		version := mod.Version
		if version == "" {
			version = "-"
		}
		commands := strings.Join(mod.Commands, ",")
		if len(mod.Languages) > 0 {
			commands = "languages: " + strings.Join(mod.Languages, ",")
		}
		if commands == "" {
			commands = "-"
		}
		errText := strings.ReplaceAll(mod.Error, "\n", " ")
		if errText == "" {
			errText = "-"
		}
		id := mod.Id
		if mod.Builtin {
			id += " (built-in)"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", id, mod.State, version, commands, formatMoltenModCpu(mod.Usage), errText)
	}
	tw.Flush()
	for _, mod := range list.Mods {
		if mod.Usage != nil && mod.Usage.Over {
			fmt.Fprintf(&sb, "\nover budget: %s: %s (molten mod disable %s)\n", mod.Id, mod.Usage.Reason, mod.Id)
		}
	}
	// After the table, so the part lines do not break its columns.
	header := false
	for _, mod := range list.Mods {
		status, ok := mod.Agents[agentparts.AgentClaudeCode]
		if !ok {
			continue
		}
		if !header {
			sb.WriteString("\nCLAUDE CODE PARTS (active ones load in Claude Code sessions started in MoltenTerm terminals)\n")
			header = true
		}
		sb.WriteString(formatMoltenPartLine(mod.Id, status))
	}
	return sb.String()
}

func moltenModNewRun(cmd *cobra.Command, args []string) error {
	configDir, err := moltenGetPath("config")
	if err != nil {
		return err
	}
	id := args[0]
	if moltenNewLanguage != "" {
		return moltenNewLanguagePackRun(configDir, id)
	}
	claudeCodeVersion := ""
	if moltenNewClaudeCode || moltenNewClaudeCodeVersion != "" {
		claudeCodeVersion, err = moltenNewPartVersion(moltenNewClaudeCodeVersion)
		if err != nil {
			return err
		}
	}
	dir, err := moltenNewMod(configDir, id, moltenNewName, moltenNewDescription, claudeCodeVersion)
	if err != nil {
		return err
	}
	moltenAnnounceChange(id)
	if moltenJson {
		return moltenWriteJson(MoltenModChange{Id: id, Action: "new", Changed: true, Path: dir})
	}
	WriteStdout("created mod %q in %s\n", id, dir)
	if claudeCodeVersion != "" {
		WriteStdout("its Claude Code part is %s (for Claude Code %s); write its hooks there\n", filepath.Join(dir, filepath.FromSlash(agentparts.DefaultClaudeCodeFolder)), claudeCodeVersion)
	}
	WriteStdout("next: molten mod validate %s && molten mod enable %s\n", id, id)
	return nil
}

// The version a new Claude Code part targets: the one given, or the installed one.
func moltenNewPartVersion(given string) (string, error) {
	if given != "" {
		return given, nil
	}
	if !moltenClaudeOnPath() {
		return "", fmt.Errorf("claude is not on the PATH: give the Claude Code version the part targets with --claude-code-version X.Y.Z")
	}
	version, err := moltenClaudeVersion()
	if err != nil {
		return "", fmt.Errorf("reading the Claude Code version (%v): give it with --claude-code-version X.Y.Z", err)
	}
	return version, nil
}

// Built-in mods have no folder: the calling tab knows them. A tab that cannot answer means no built-in check, and the
// command goes on with the mod folders.
func moltenIsBuiltin(id string) bool {
	list, err := moltenGetModList()
	if err != nil {
		return false
	}
	for _, mod := range list.Mods {
		if mod.Id == id {
			return mod.Builtin
		}
	}
	return false
}

func moltenRefuseBuiltin(id string, action string) error {
	if moltenIsBuiltin(id) {
		return fmt.Errorf("%q is a built-in mod and cannot be %s; turn it off with molten mod disable %s", id, action, id)
	}
	return nil
}

func moltenBuiltinToggle(configDir string, id string, enable bool) error {
	changed, err := moltenSetBuiltinEnabled(configDir, id, enable)
	if err != nil {
		return err
	}
	if changed {
		moltenAnnounceChange(id)
	}
	action := "disable"
	if enable {
		action = "enable"
	}
	if moltenJson {
		return moltenWriteJson(MoltenModChange{Id: id, Action: action, Changed: changed, Path: "builtin:" + id, Trust: "builtin"})
	}
	switch {
	case changed && enable:
		WriteStdout("enabled built-in mod %q\n", id)
	case changed:
		WriteStdout("disabled built-in mod %q\n", id)
	case enable:
		WriteStdout("built-in mod %q is already enabled\n", id)
	default:
		WriteStdout("built-in mod %q is already disabled\n", id)
	}
	return nil
}

func moltenModToggle(id string, enable bool) error {
	configDir, err := moltenGetPath("config")
	if err != nil {
		return err
	}
	if err := moltenCheckModId(id); err != nil {
		return err
	}
	if moltenIsBuiltin(id) {
		return moltenBuiltinToggle(configDir, id, enable)
	}
	dir, err := moltenExistingModDir(configDir, id)
	if err != nil {
		return err
	}
	parts, err := moltenGetPartContext()
	if err != nil {
		return err
	}
	partBefore := parts.state(id)
	trustState := ""
	if enable {
		if _, err := os.Stat(filepath.Join(dir, MoltenManifestFileName)); err != nil {
			return fmt.Errorf("mod %q has no %s", id, MoltenManifestFileName)
		}
		// A language pack runs no code: nothing to trust (FR-I18N-002, NFR-I18N-005).
		if manifest, readErr := moltenReadTemplateManifest(id); readErr == nil && manifest.isDataOnly() {
			trustState = MoltenTrustDataOnly
		} else {
			trustState, err = moltenEnsureTrusted(id)
			if err != nil {
				return err
			}
		}
	}
	changed, err := moltenSetEnabled(configDir, id, enable)
	if err != nil {
		return err
	}
	// An enabled but untrusted mod (mods.json edited by hand) starts once trusted, though its state did not change;
	// so does a Claude Code part trusted on its own.
	changed = changed || trustState == MoltenTrustAnswerTrusted || trustState == MoltenTrustAnswerPartTrusted
	action := "disable"
	if enable {
		action = "enable"
	}
	if changed {
		moltenAnnounceChange(id)
	}
	if !moltenJson {
		switch {
		case changed && enable:
			WriteStdout("enabled mod %q; check it with: molten mod list\n", id)
		case changed:
			WriteStdout("disabled mod %q\n", id)
		case enable:
			WriteStdout("mod %q is already enabled\n", id)
		default:
			WriteStdout("mod %q is already disabled\n", id)
		}
		// When the part was already off for want of trust, the note below has nothing to say.
		if trustState == MoltenTrustAnswerPartDeclined && partBefore.State == agentparts.PartStateUntrusted {
			WriteStdout("its Claude Code part was not trusted and stays off; its MoltenTerm part runs (molten mod enable %s asks again)\n", id)
		}
	}
	note := parts.note(id, partBefore)
	if moltenJson {
		return moltenWriteJson(MoltenModChange{Id: id, Action: action, Changed: changed, Path: dir, Trust: trustState, ClaudeCode: note})
	}
	return nil
}

// Asks the calling tab whether the user trusts the mod, unless they already did, and records the answer. Nothing of
// the mod runs before this returns "trusted".
func moltenEnsureTrusted(id string) (string, error) {
	dataDir, err := moltenGetPath("data")
	if err != nil {
		return "", err
	}
	configDir, err := moltenGetPath("config")
	if err != nil {
		return "", err
	}
	entry, trusted, err := moltenReadTrustEntry(dataDir, id)
	if err != nil {
		return "", err
	}
	part, partErr := agentparts.ReadClaudeCodePart(moltenModsDir(configDir), id)
	if partErr != nil {
		return "", fmt.Errorf("mod %q: %v", id, partErr)
	}
	needs := moltenTrustNeeded(trusted, entry, part != nil)
	if needs == moltenTrustNeedsNothing {
		return "already", nil
	}
	partsOnly := needs == moltenTrustNeedsPart
	if partsOnly {
		WriteStderr("molten: mod %q now carries a Claude Code part: waiting for your approval of it in MoltenTerm…\n", id)
	} else {
		WriteStderr("molten: waiting for your approval of mod %q in MoltenTerm…\n", id)
	}
	var result MoltenTrustPromptResult
	err = moltenTabRequest(MoltenTrustPromptRpcCommand, map[string]any{"id": id, "partsonly": partsOnly}, MoltenTrustRpcTimeoutMs, &result)
	if err != nil {
		return "", err
	}
	// Declining the part alone leaves the trusted MoltenTerm part running.
	if partsOnly && result.Answer != MoltenTrustAnswerTrusted {
		return MoltenTrustAnswerPartDeclined, nil
	}
	err = moltenTrustAnswerError(id, result.Answer)
	if err != nil {
		return "", err
	}
	name := id
	if manifest, readErr := moltenReadTemplateManifest(id); readErr == nil && manifest.Name != "" {
		name = manifest.Name
	}
	var agents []string
	if part != nil {
		agents = []string{agentparts.AgentClaudeCode}
	}
	err = moltenSetTrustedAgents(dataDir, id, name, agents, time.Now())
	if err != nil {
		return "", err
	}
	if partsOnly {
		return MoltenTrustAnswerPartTrusted, nil
	}
	return MoltenTrustAnswerTrusted, nil
}

const (
	moltenTrustNeedsNothing = "nothing"
	moltenTrustNeedsMod     = "mod"
	moltenTrustNeedsPart    = "part"
)

// What the user still has to trust: the whole mod, only its Claude Code part (trusted before it had one), or
// nothing.
func moltenTrustNeeded(trusted bool, entry MoltenTrustEntry, hasPart bool) string {
	if !trusted {
		return moltenTrustNeedsMod
	}
	if hasPart && !moltenTrustCovers(entry, agentparts.AgentClaudeCode) {
		return moltenTrustNeedsPart
	}
	return moltenTrustNeedsNothing
}

func moltenTrustAnswerError(id string, answer string) error {
	switch answer {
	case MoltenTrustAnswerTrusted:
		return nil
	case MoltenTrustAnswerDeclined:
		return fmt.Errorf("mod %q was not trusted: it stays disabled", id)
	case MoltenTrustAnswerTimeout:
		return fmt.Errorf("mod %q waits for your approval: no answer within %d minutes, run molten mod enable %s again", id, MoltenTrustTimeoutMs/60000, id)
	default:
		return fmt.Errorf("unexpected answer %q from the trust prompt", answer)
	}
}

func moltenReadTemplateManifest(id string) (MoltenTemplateManifest, error) {
	var manifest MoltenTemplateManifest
	configDir, err := moltenGetPath("config")
	if err != nil {
		return manifest, err
	}
	data, err := os.ReadFile(filepath.Join(moltenModsDir(configDir), id, MoltenManifestFileName))
	if err != nil {
		return manifest, err
	}
	err = json.Unmarshal(data, &manifest)
	return manifest, err
}

func moltenModUntrustRun(cmd *cobra.Command, args []string) error {
	id := args[0]
	err := moltenCheckModId(id)
	if err != nil {
		return err
	}
	err = moltenRefuseBuiltin(id, "untrusted")
	if err != nil {
		return err
	}
	configDir, err := moltenGetPath("config")
	if err != nil {
		return err
	}
	dataDir, err := moltenGetPath("data")
	if err != nil {
		return err
	}
	parts, err := moltenGetPartContext()
	if err != nil {
		return err
	}
	partBefore := parts.state(id)
	changed, err := moltenUntrustMod(configDir, dataDir, id)
	if err != nil {
		return err
	}
	if changed {
		moltenAnnounceChange(id)
	}
	if !moltenJson {
		WriteStdout("%s\n", moltenUntrustMessage(id, changed))
	}
	note := parts.note(id, partBefore)
	if moltenJson {
		return moltenWriteJson(MoltenModChange{Id: id, Action: "untrust", Changed: changed, Trust: MoltenTrustNone, ClaudeCode: note})
	}
	return nil
}

// Takes the user's approval of a mod back (#1880): its trust record is forgotten and it is no longer enabled, so the
// next `molten mod enable` asks again. "Revoke trust" in Settings > Mods leaves the same two files in the same state
// (MoltenHost.revokeTrust in frontend/molten/molten-host.ts). Reports whether either file changed.
func moltenUntrustMod(configDir string, dataDir string, id string) (bool, error) {
	forgotten, err := moltenForgetTrust(dataDir, id)
	if err != nil {
		return false, err
	}
	disabled, err := moltenSetEnabled(configDir, id, false)
	if err != nil {
		return false, err
	}
	return forgotten || disabled, nil
}

func moltenUntrustMessage(id string, changed bool) string {
	if changed {
		return fmt.Sprintf("mod %q is stopped and no longer trusted; enabling it again asks you first", id)
	}
	return fmt.Sprintf("mod %q was not trusted", id)
}

func moltenGetHistory() (*molten.History, error) {
	configDir, err := moltenGetPath("config")
	if err != nil {
		return nil, err
	}
	dataDir, err := moltenGetPath("data")
	if err != nil {
		return nil, err
	}
	return molten.MakeHistory(molten.HistoryDir(dataDir), moltenModsDir(configDir), moltenStateFile(configDir)), nil
}

func moltenUndoRun(cmd *cobra.Command, args []string) error {
	history, err := moltenGetHistory()
	if err != nil {
		return err
	}
	parts, err := moltenGetPartContext()
	if err != nil {
		return err
	}
	// Every mod may change: its part's state is read before and after.
	before := map[string]MoltenPartStatus{}
	if ids, err := os.ReadDir(moltenModsDir(parts.configDir)); err == nil {
		for _, entry := range ids {
			before[entry.Name()] = parts.state(entry.Name())
		}
	}
	target, undoEntry, err := history.Undo(time.Now())
	if err != nil {
		return err
	}
	moltenAnnounceChange(undoEntry.Ids...)
	if !moltenJson {
		changed := strings.Join(undoEntry.Ids, ", ")
		if changed == "" {
			changed = "no mod"
		}
		WriteStdout("restored the mods as after change #%d (%s); changed: %s\n", target.Seq, moltenFormatTime(target.Time), changed)
	}
	notes := map[string]*MoltenClaudeCodeNote{}
	for _, id := range undoEntry.Ids {
		if note := parts.note(id, before[id]); note != nil {
			notes[id] = note
		}
	}
	if moltenJson {
		return moltenWriteJson(map[string]any{"restored": target, "recorded": undoEntry, "claudecode": notes})
	}
	return nil
}

func moltenHistoryRun(cmd *cobra.Command, args []string) error {
	history, err := moltenGetHistory()
	if err != nil {
		return err
	}
	entries, err := history.Entries()
	if err != nil {
		return err
	}
	position, _ := molten.HistoryPosition(entries)
	if moltenJson {
		if entries == nil {
			entries = []molten.HistoryEntry{}
		}
		return moltenWriteJson(map[string]any{"position": position, "entries": entries})
	}
	WriteStdout("%s", formatMoltenHistory(entries, position))
	return nil
}

func moltenFormatTime(rfc3339 string) string {
	t, err := time.Parse(time.RFC3339, rfc3339)
	if err != nil {
		return rfc3339
	}
	return t.Local().Format("2006-01-02 15:04:05")
}

// Newest first; the arrow marks the change whose state the mods are in.
func formatMoltenHistory(entries []molten.HistoryEntry, position int) string {
	if len(entries) == 0 {
		return "no recorded change yet\n"
	}
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 0, 2, ' ', 0)
	fmt.Fprintf(tw, "\t#\tTIME\tKIND\tMODS\n")
	for i := len(entries) - 1; i >= 0; i-- {
		entry := entries[i]
		mark := ""
		if entry.Seq == position {
			mark = "->"
		}
		kind := entry.Kind
		if entry.Kind == molten.HistoryKindUndo {
			kind = fmt.Sprintf("undo (back to #%d)", entry.Target)
		}
		mods := strings.Join(entry.Ids, ",")
		if mods == "" {
			mods = "-"
		}
		fmt.Fprintf(tw, "%s\t%d\t%s\t%s\t%s\n", mark, entry.Seq, moltenFormatTime(entry.Time), kind, mods)
	}
	tw.Flush()
	return sb.String()
}

// Like `mod`: without RunE cobra would answer an unknown subcommand with exit code 0.
func moltenAgentRun(cmd *cobra.Command, args []string) error {
	if len(args) == 0 {
		return cmd.Help()
	}
	moltenReportError(fmt.Errorf("unknown agent subcommand %q (see molten help)", args[0]))
	return nil
}

func moltenAgentEnv() (molten.AgentEnv, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return molten.AgentEnv{}, err
	}
	dataDir, err := moltenGetPath("data")
	if err != nil {
		return molten.AgentEnv{}, err
	}
	return molten.AgentEnv{Home: home, DataDir: dataDir, Getenv: os.Getenv}, nil
}

func moltenAgentListRun(cmd *cobra.Command, args []string) error {
	if moltenAgentListFeatures {
		return moltenAgentFeaturesRun()
	}
	// The agents running now, by first name (FR-CONT-015): first, since they are who an agent hands work to.
	active, activeErr := moltenActiveAgents()
	if moltenAgentListActive {
		if activeErr != nil {
			return activeErr
		}
		if moltenJson {
			return moltenWriteJson(active)
		}
		WriteStdout("%s", formatMoltenActiveAgents(active))
		return nil
	}
	env, err := moltenAgentEnv()
	if err != nil {
		return err
	}
	statuses := []molten.AgentStatus{}
	for _, profile := range molten.AgentProfiles {
		statuses = append(statuses, profile.Status(env))
	}
	listings := moltenAgentListings(env)
	if moltenJson {
		rtn := MoltenAgentList{Agents: listings, Guides: statuses}
		if activeErr == nil {
			rtn.Active = active.Agents
		}
		return moltenWriteJson(rtn)
	}
	activeText := ""
	if activeErr == nil {
		activeText = "Running now:\n" + formatMoltenActiveAgents(active) + formatMoltenLockedNames(active.Locked) + "\n"
	}
	WriteStdout("%s%s\nMolten guides:\n%s", activeText, formatMoltenAgentListings(listings), formatMoltenAgents(statuses))
	return nil
}

func moltenGuideState(installed bool, foreign bool, declined bool, version string) string {
	switch {
	case installed:
		return "v" + version
	case foreign:
		return "no (path taken)"
	case declined:
		return "no (removed)"
	}
	return "no"
}

// The folder holding the agent's guides: a skill is a folder of its own inside it, a command a file.
func moltenGuidesDir(status molten.AgentStatus) string {
	if status.Format == "skill" {
		return filepath.Dir(filepath.Dir(status.Path))
	}
	return filepath.Dir(status.Path)
}

func formatMoltenAgents(statuses []molten.AgentStatus) string {
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 0, 2, ' ', 0)
	header := []string{"AGENT"}
	for _, guide := range molten.AgentGuides {
		header = append(header, strings.ToUpper(guide.Name))
	}
	fmt.Fprintf(tw, "%s\tTYPE\tPATH\n", strings.Join(header, "\t"))
	for _, status := range statuses {
		cells := []string{status.Id}
		for i := range molten.AgentGuides {
			if i < len(status.Guides) {
				g := status.Guides[i]
				cells = append(cells, moltenGuideState(g.Installed, g.Foreign, status.Declined, g.Version))
				continue
			}
			if i == 0 {
				cells = append(cells, moltenGuideState(status.Installed, status.Foreign, status.Declined, status.Version))
				continue
			}
			cells = append(cells, "no")
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\n", strings.Join(cells, "\t"), status.Format, moltenGuidesDir(status))
	}
	tw.Flush()
	sb.WriteString("\nMoltenTerm installs and updates them at start for every agent on your PATH, except those removed\n")
	sb.WriteString("install or update now with: molten agent install <agent>\n")
	return sb.String()
}

// The user sees where molten writes before it writes (FR-MORPH-006); --yes is for scripts and agents.
func moltenConfirm(question string) bool {
	if moltenAgentYes || !moltenStdinIsTerminal() {
		return true
	}
	WriteStderr("%s [y/N] ", question)
	var answer string
	fmt.Fscanln(os.Stdin, &answer)
	answer = strings.ToLower(strings.TrimSpace(answer))
	return answer == "y" || answer == "yes"
}

func moltenStdinIsTerminal() bool {
	info, err := os.Stdin.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

func moltenAgentInstallRun(cmd *cobra.Command, args []string) error {
	profile, err := molten.FindAgent(args[0])
	if err != nil {
		return err
	}
	env, err := moltenAgentEnv()
	if err != nil {
		return err
	}
	if !moltenJson {
		WriteStdout("molten will write these %s files for %s:\n", profile.Format, profile.Name)
		for _, guide := range molten.AgentGuides {
			WriteStdout("  %s\n", profile.GuidePath(env, guide))
		}
	}
	retired := profile.InstalledRetiredGuides(env)
	if !moltenConfirm("write it?") {
		return fmt.Errorf("nothing written")
	}
	_, installErr := profile.Install(env, wavebase.WaveVersion)
	if err := molten.SetAgentDeclined(env.DataDir, profile.Id, false); err != nil {
		installErr = errors.Join(installErr, err)
	}
	status := profile.Status(env)
	if moltenJson {
		if installErr != nil {
			return installErr
		}
		return moltenWriteJson(status)
	}
	where := "In " + profile.Name + ", type:"
	if profile.Id == "generic" {
		where = "Tell your coding agent:"
	}
	for _, guide := range status.Guides {
		if guide.Installed {
			WriteStdout("%s installed. %s\n  %s\n", guide.Name, where, guide.Invocation)
		}
	}
	for _, name := range retired {
		WriteStdout("%s removed: %s replaces it\n", name, molten.RetiredGuideReplacement(name))
	}
	return installErr
}

func moltenAgentRemoveRun(cmd *cobra.Command, args []string) error {
	profile, err := molten.FindAgent(args[0])
	if err != nil {
		return err
	}
	env, err := moltenAgentEnv()
	if err != nil {
		return err
	}
	path, removed, err := profile.Remove(env)
	if err != nil {
		return err
	}
	// The guides live in each account's folder too (FR-ACCT-008, #2687).
	for _, agent := range agentaccounts.Agents() {
		if agent.ProfileId != profile.Id || !agent.GuidesInFolder {
			continue
		}
		for _, folder := range moltenAccountFolders(agent) {
			if _, folderRemoved, err := profile.Remove(agentaccounts.WithFolder(env, agent, folder)); err == nil {
				removed = removed || folderRemoved
			}
		}
	}
	// Without this, the next start would install them again (FR-ONB-006).
	if err := molten.SetAgentDeclined(env.DataDir, profile.Id, true); err != nil {
		return err
	}
	if moltenJson {
		return moltenWriteJson(map[string]any{"id": profile.Id, "path": path, "removed": removed})
	}
	if !removed {
		WriteStdout("no molten guide is installed for %s\n", profile.Name)
	} else {
		WriteStdout("removed %s\n", path)
	}
	if profile.Executable != "" {
		WriteStdout("MoltenTerm will no longer install them for %s at start; molten agent install %s brings them back\n", profile.Name, profile.Id)
	}
	return nil
}

func moltenDocsRun(cmd *cobra.Command, args []string) error {
	dataDir, err := moltenGetPath("data")
	if err != nil {
		return err
	}
	dir := molten.DocsDir(dataDir, wavebase.WaveVersion)
	err = molten.WriteDocs(dir)
	if err != nil {
		return err
	}
	if _, pruneErr := molten.PruneDocs(dataDir, dir); pruneErr != nil {
		WriteStderr("molten: could not remove the docs of other versions: %v\n", pruneErr)
	}
	if moltenJson {
		return moltenWriteJson(map[string]any{"path": dir, "version": wavebase.WaveVersion})
	}
	WriteStdout("%s\n", dir)
	return nil
}

func moltenModRemoveRun(cmd *cobra.Command, args []string) error {
	configDir, err := moltenGetPath("config")
	if err != nil {
		return err
	}
	dataDir, err := moltenGetPath("data")
	if err != nil {
		return err
	}
	id := args[0]
	err = moltenRefuseBuiltin(id, "removed")
	if err != nil {
		return err
	}
	parts, err := moltenGetPartContext()
	if err != nil {
		return err
	}
	partBefore := parts.state(id)
	dest, err := moltenRemoveMod(configDir, dataDir, moltenSystemTrashDir(), id, time.Now())
	if err != nil {
		return err
	}
	moltenAnnounceChange(id)
	if !moltenJson {
		WriteStdout("removed mod %q; its folder is now %s\n", id, dest)
	}
	note := parts.note(id, partBefore)
	if moltenJson {
		return moltenWriteJson(MoltenModChange{Id: id, Action: "remove", Changed: true, Path: dest, ClaudeCode: note})
	}
	return nil
}

func moltenModValidateRun(cmd *cobra.Command, args []string) error {
	for _, id := range args {
		if err := moltenCheckModId(id); err != nil {
			return err
		}
	}
	var resp MoltenValidateResponse
	err := moltenTabRequest(MoltenModValidateRpcCommand, map[string]any{"ids": args}, MoltenRpcTimeoutMs, &resp)
	if err != nil {
		return err
	}
	failed := 0
	for i := range resp.Results {
		moltenCheckClaudeCodePart(&resp.Results[i])
		if !resp.Results[i].Ok {
			failed++
		}
	}
	if failed > 0 {
		WshExitCode = 1
	}
	if moltenJson {
		return moltenWriteJson(resp)
	}
	WriteStdout("%s", formatMoltenValidation(resp.Results))
	return nil
}

func formatMoltenValidation(results []MoltenValidationResult) string {
	if len(results) == 0 {
		return "no mods to validate\n"
	}
	var sb strings.Builder
	for _, result := range results {
		warnings := 0
		for _, problem := range result.Problems {
			if problem.Severity == MoltenSeverityWarning {
				warnings++
			}
		}
		if result.Ok {
			switch warnings {
			case 0:
				fmt.Fprintf(&sb, "%s: ok\n", result.Id)
			case 1:
				fmt.Fprintf(&sb, "%s: ok (1 warning)\n", result.Id)
			default:
				fmt.Fprintf(&sb, "%s: ok (%d warnings)\n", result.Id, warnings)
			}
		}
		for _, problem := range result.Problems {
			location := problem.File
			if problem.Line > 0 {
				location = fmt.Sprintf("%s:%d", location, problem.Line)
				if problem.Column > 0 {
					location = fmt.Sprintf("%s:%d", location, problem.Column)
				}
			}
			kind := ""
			if problem.Severity == MoltenSeverityWarning {
				kind = "warning: "
			}
			fmt.Fprintf(&sb, "%s: %s%s: %s\n", result.Id, kind, location, problem.Message)
		}
	}
	return sb.String()
}

func moltenHelpRun(cmd *cobra.Command, args []string) error {
	list, listErr := moltenGetModList()
	if moltenJson {
		builtins := []MoltenCommandInfo{}
		for _, line := range moltenBuiltinHelp {
			builtins = append(builtins, MoltenCommandInfo{Name: line[0], Description: line[1]})
		}
		out := map[string]any{"builtin": builtins, "commands": []MoltenCommandInfo{}}
		if listErr == nil {
			out["commands"] = list.Commands
		}
		return moltenWriteJson(out)
	}
	WriteStdout("%s", formatMoltenHelp(list))
	if listErr != nil {
		WriteStderr("molten: mod commands unavailable: %v\n", listErr)
	}
	return nil
}

// moltenBrowserHelpMarker stands in moltenBuiltinHelp for the lines of the browser commands, which are written from the
// bindings of pkg/molten/mcpbrowser (withBrowserHelp), never by hand: a tool's command shows up here by being bound.
const moltenBrowserHelpMarker = "browser ..."

func withBrowserHelp(lines [][2]string) [][2]string {
	var browser [][2]string
	for _, b := range mcpbrowser.CliBindings() {
		if b.Existing || !strings.HasPrefix(b.Command, mcpbrowser.CliGroup+" ") {
			continue
		}
		browser = append(browser, [2]string{mcpbrowser.CliSyntax(b), b.Short})
	}
	for _, only := range mcpbrowser.CliOnlyCommands() {
		browser = append(browser, [2]string{mcpbrowser.CliOnlySyntax(only), only.Short})
	}
	var rtn [][2]string
	for _, line := range lines {
		if line[0] != moltenBrowserHelpMarker {
			rtn = append(rtn, line)
			continue
		}
		rtn = append(rtn, browser...)
	}
	return rtn
}

var moltenBuiltinHelp = withBrowserHelp([][2]string{
	{"mod new <id> [--claude-code]", "create a mod from a template (disabled until enabled), with a Claude Code part"},
	{"mod new <id> --language <code>", "create a language pack: data only, no code, no trust prompt"},
	{"mod list", "list the mods of this tab and their state, and their Claude Code parts"},
	{"mod validate [id...]", "check mods without running them"},
	{"mod enable <id>", "enable a mod in every tab (asks you to trust it first)"},
	{"mod disable <id>", "disable a mod in every tab"},
	{"mod untrust <id>", "stop a mod and forget that you trusted it"},
	{"mod remove <id>", "disable a mod and move its folder to the trash"},
	{"undo", "restore the mods as they were before the last change (repeat to go further back)"},
	{"history", "list the recorded changes to the mods"},
	{"docs", "write the offline mod documentation and print its folder"},
	{"i18n export [--lang <code>] [--missing]", "the English interface strings; --lang the current translation; --missing those still to translate"},
	{"i18n check <file> [--lang <code>]", "check a language pack's dictionary as MoltenTerm loads it"},
	{"i18n status", "the interface languages and how many strings each lacks"},
	{"agent list", "the coding agents (installed, version, capabilities) and where the molten guides are installed"},
	{"agent list --features", "which MoltenTerm feature works with which agent (native, adapted, process-only, none) and why"},
	{"agent install <agent>", "install /mt-morph, /mt-pipeline, /mt-bug and /mt-browser for a coding agent"},
	{"agent remove <agent>", "remove the molten guides from a coding agent, and stop installing them at start"},
	{moltenBrowserHelpMarker, ""},
	{"project link [folder]", "link this workspace to its project (default: this terminal's folder)"},
	{"project show", "show this workspace's project, its pipeline and its conventions"},
	{"project logo [file]", "use an image of the project as the workspace icon"},
	{"project validate [folder]", "check the project's pipeline (.molten/project.json) without running it"},
	{"project group", "list this workspace's product group: each member with its workspace, folder and state"},
	{"project deps", "check this workspace's project dependencies on its group: stale or in sync, with the commits since the last sync"},
	{"project sync [source]", "run the project's sync for a dependency against a clean worktree of the source, and wait for its end (nothing is committed)"},
	{"project unlink", "remove this workspace's project link"},
	{"rail group list", "the rail's groups (MoltenTerm's own, never written in a project) and their workspaces"},
	{"rail group add [workspace] --to <workspace|group>", "group a workspace (default: this terminal's) with another, or add it to a group"},
	{"rail group remove [workspace]", "take a workspace out of its group"},
	{"rail group rename <group> [name]", "name a group; without a name it follows its first workspace's name again"},
	{"rail group ungroup <group>", "dissolve a group; its workspaces stay in place"},
	{"work path [<ticket>]", "make the project's work folder of a ticket (.molten/work/<N>-<title>, or misc/<date> without one) and print its path: keep there what the developer may want to see again"},
	{"worktree link [folder]", "link this terminal to the git worktree its task runs in"},
	{"worktree show", "show this terminal's worktree link and the tree of its folder"},
	{"worktree unlink", "remove this terminal's worktree link (the worktree is untouched)"},
	{"task show [--section <name>]", "this workspace's task checkpoint: what every agent continues from"},
	{"task edit", "open the task checkpoint in the editor; automatic updates keep what you write"},
	{"task history", "the earlier versions of the task checkpoint"},
	{"task restore <n>", "restore a version of the task checkpoint (the current one goes to the history)"},
	{"task clear", "start a new task (the current checkpoint stays in the history)"},
	{"ci run [branch] [--only <jobs>] [--force]", "run the project's local CI on a branch (default: the one checked out in this folder's worktree) through Mission Control and wait for the verdict; exit 0 green, 1 red"},
	{"ci status [rev]", "say whether the local CI is green on a revision (exit 0 green, 1 red, 2 not run yet)"},
	{"resources [--json]", "what this computer takes: how many heavy commands may run at once and how wide, how many more agents may start now; read it before you start a background agent (exit 0 always)"},
	{"slot run [--kind K] [--no-wait] [--wide] -- <command> [args...]", "run a full test suite, a build or a browser test in its turn: waits for a heavy-work slot, runs narrower (GOMAXPROCS, VITEST_MAX_WORKERS) and at a lower priority, gives the slot back when it ends and exits with the command's own code (75 with --no-wait when no slot is free; --kind tests|build|e2e, --ticket N name the run; --wide keeps the width)"},
	{"slot acquire [--kind tests|build|e2e] [--no-wait]", "for a script that cannot wrap its commands: wait for a heavy-work slot and print its id; it lasts as long as the script's shell runs, and `slot release <id>` gives it back sooner"},
	{"slot release <id>", "give a heavy-work slot back"},
	{"slot status [--json]", "who holds the heavy-work slots and who waits for one"},
	{"pipeline setup show", "from the pipeline tab's terminal: the setup screen the developer is on, its numbered steps in plain words, the open proposals"},
	{"pipeline setup propose <change-json> --why <reason>", "propose one step or version change in the setup panel; the developer accepts or declines it there"},
	{"pipeline setup flag <point> [--step rc/<n>] [--answer …]", "flag a point to check in the setup panel, with your proposed answer"},
	{"pipeline setup explain <rc/n|public/n> | --clear", "highlight the step you are explaining in the setup panel"},
	{"pipeline setup withdraw <key>", "take back one of your open proposals or flags"},
	{"morph design <mod-id> [--name <title>]", "open the mod design view: a guiding panel to the right of this terminal, in its tab (a second call focuses it)"},
	{"morph design show", "the design as the panel shows it: steps, questions and the developer's answers, plan, draft"},
	{"morph design step|ask|answer|plan|draft", "keep the design panel in step with the conversation (details: morph-design.md in molten docs)"},
	{"bug search <words>", "find MoltenTerm issues about a bug, open and fixed, with what to do"},
	{"bug report --title … --what …", "prepare a MoltenTerm bug report; --yes files it once you approved"},
	{"bug comment <issue> --what …", "add your case to an existing MoltenTerm issue; --yes posts it"},
	{"release plan [--rc|--public]", "the next release of this project, the milestone it ships and its open issues"},
	{"release promote --workflow <file> [--tag <tag>]", "bring the trunk (the version's release line, with --tag) onto the release branch once its CI is green"},
	{"release ready <tag> [--pr]", "check, before anything is written, that the cut can go through; creates the release ticket when the milestone holds none"},
	{"release prepare <tag> [--pr]", "bump the version and draft the notes beside the checkout, without committing (--pr: on the RC branch from the trunk)"},
	{"release reconcile <tag>", "once, merge the release branch into the prepared RC branch with -s ours"},
	{"release open-pr <tag>", "commit the prepared release on its RC branch, push it and open its pull request"},
	{"release merge-pr <tag> [--method merge]", "merge the release's pull request once its required checks are green"},
	{"release tag <tag> [--rc-branch]", "tag the merge commit of the release's pull request and push the tag (--rc-branch: a candidate on its RC branch)"},
	{"release notes <tag> [--plain|--check]", "rewrite the prepared notes with the project's coding agent, or audit them"},
	{"release finalize <tag>", "commit, tag and push the prepared release atomically"},
	{"release sync-back <tag> [--merge]", "carry the release commit back to the trunk by pull request (--merge: merge the tag in with a merge commit)"},
	{"release close-milestone <tag>", "close the milestone of a published public release"},
	{"release rehearse --workflow <file>", "build the release files from the trunk on GitHub without a tag or a release, and say where they are"},
	{"release freeze <version> [--at <commit>] [--no-milestone] [--allow-open]", "cut the release line of a milestone (rc-X.Y.Z) from one commit of the trunk, by default the one the installed gold was built from, and push it to origin; open issues in the milestone block it"},
	{"release unfreeze <version>", "abandon a release line: delete it on origin once every commit of it has its equivalent on the trunk (the tags cut on it stay)"},
	{"release line [--ticket N] [--json]", "with a ticket: the branch its worktree is cut from and the branch its pull request targets (the release line for a ticket of the frozen milestone, else the trunk); without: the release line against the trunk"},
	{"release carry [<pr|commit>] [--ticket N --to <side>] [--json]", "carry a fix between the release line and the trunk by a pull request of its own (cherry-pick, never forced); run again, it updates the open one"},
	{"session list [--json]", "the terminal sessions that keep running across restarts, where they are and what runs in them"},
	{"session show <id>", "focus a session's pane, or attach it to a new pane in this tab"},
	{"session end <id> [--yes]", "end a session (asks first; never the one this command runs in)"},
	{"version", "the MoltenTerm version and the Wave Terminal release it is based on (also --version)"},
	{"help", "this list"},
	{"<command> [args...]", "run a command provided by an enabled mod"},
})

func formatMoltenHelp(list *MoltenModList) string {
	var sb strings.Builder
	sb.WriteString("usage: molten [--json] [--timeout <seconds>] <command> [args...]\n\nbuilt-in commands:\n")
	tw := tabwriter.NewWriter(&sb, 0, 0, 2, ' ', 0)
	for _, line := range moltenBuiltinHelp {
		fmt.Fprintf(tw, "  %s\t%s\n", line[0], line[1])
	}
	tw.Flush()
	sb.WriteString("\nmod commands:\n")
	if list == nil || len(list.Commands) == 0 {
		sb.WriteString("  (none: enable a mod with molten mod enable <id>)\n")
		return sb.String()
	}
	tw = tabwriter.NewWriter(&sb, 0, 0, 2, ' ', 0)
	for _, command := range list.Commands {
		description := command.Description
		if description == "" {
			description = "-"
		}
		fmt.Fprintf(tw, "  %s\t%s\t(%s)\n", command.Name, description, command.ModId)
	}
	tw.Flush()
	return sb.String()
}

type moltenRunOptions struct {
	Json       bool
	TimeoutSec int
	Help       bool
	Version    bool
	Command    string
	Args       []string
}

// Options are read only before the command name; everything after it goes to the mod command untouched.
func moltenParseRunOptions(args []string) (moltenRunOptions, error) {
	opts := moltenRunOptions{TimeoutSec: MoltenRunDefaultTimeoutSec}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		switch {
		case arg == "--json":
			opts.Json = true
		case arg == "-h" || arg == "--help":
			opts.Help = true
		case arg == "--version":
			opts.Version = true
		case arg == "--timeout" || strings.HasPrefix(arg, "--timeout="):
			value := strings.TrimPrefix(arg, "--timeout=")
			if arg == "--timeout" {
				if i+1 >= len(args) {
					return opts, fmt.Errorf("--timeout needs a number of seconds")
				}
				i++
				value = args[i]
			}
			seconds, err := strconv.Atoi(value)
			if err != nil || seconds <= 0 {
				return opts, fmt.Errorf("--timeout needs a positive number of seconds (got %q)", value)
			}
			opts.TimeoutSec = seconds
		case strings.HasPrefix(arg, "-"):
			return opts, fmt.Errorf("unknown option %q (molten options go before the command)", arg)
		default:
			opts.Command = arg
			opts.Args = append([]string{}, args[i+1:]...)
			return opts, nil
		}
	}
	return opts, nil
}

func moltenRootRun(cmd *cobra.Command, args []string) error {
	opts, err := moltenParseRunOptions(args)
	moltenJson = opts.Json
	if err != nil {
		moltenReportError(err)
		return nil
	}
	// Answered without the app: the version is the binary's own.
	if opts.Version {
		if err := moltenVersionRun(); err != nil {
			moltenReportError(err)
		}
		return nil
	}
	if opts.Command == moltenVersionCmd.Name() && !opts.Help {
		return moltenRunSubcommand(opts)
	}
	err = preRunSetupRpcClient(cmd, args)
	if err != nil {
		moltenReportError(err)
		return nil
	}
	if opts.Help || opts.Command == "" {
		return moltenWrap(moltenHelpRun)(cmd, nil)
	}
	// `molten --json history` reaches here because the options come first: hand it to the built-in subcommand.
	if moltenIsBuiltinSubcommand(opts.Command) {
		return moltenRunSubcommand(opts)
	}
	return moltenWrap(func(cmd *cobra.Command, _ []string) error { return moltenRunModCommand(opts) })(cmd, nil)
}

func moltenIsBuiltinSubcommand(name string) bool {
	for _, sub := range moltenCmd.Commands() {
		if sub.Name() == name {
			return true
		}
	}
	return false
}

func moltenRunSubcommand(opts moltenRunOptions) error {
	sub, rest, err := moltenCmd.Find(append([]string{opts.Command}, opts.Args...))
	if err != nil || sub == moltenCmd || sub.RunE == nil {
		moltenReportError(fmt.Errorf("unknown subcommand %q (see molten help)", strings.Join(append([]string{opts.Command}, opts.Args...), " ")))
		return nil
	}
	if sub == moltenModCmd && len(rest) > 0 {
		return moltenModRun(sub, rest)
	}
	err = sub.ParseFlags(rest)
	if err != nil {
		moltenReportError(err)
		return nil
	}
	moltenJson = moltenJson || opts.Json
	err = sub.ValidateArgs(sub.Flags().Args())
	if err != nil {
		moltenReportError(err)
		return nil
	}
	return sub.RunE(sub, sub.Flags().Args())
}

func moltenReadStdin() (string, error) {
	info, err := os.Stdin.Stat()
	if err != nil {
		return "", nil
	}
	// Only a pipe or a file is read: a terminal would wait for the user, and a closed stdin has nothing to give.
	if info.Mode()&(os.ModeNamedPipe) == 0 && !info.Mode().IsRegular() {
		return "", nil
	}
	data, err := io.ReadAll(io.LimitReader(os.Stdin, MoltenMaxStdinBytes+1))
	if err != nil {
		return "", fmt.Errorf("reading stdin: %w", err)
	}
	if len(data) > MoltenMaxStdinBytes {
		return "", fmt.Errorf("stdin is larger than %d bytes", MoltenMaxStdinBytes)
	}
	return string(data), nil
}

func moltenRunModCommand(opts moltenRunOptions) error {
	stdin, err := moltenReadStdin()
	if err != nil {
		return err
	}
	req := MoltenRunRequest{
		Command: opts.Command,
		Args:    opts.Args,
		Stdin:   stdin,
		BlockId: os.Getenv("WAVETERM_BLOCKID"),
	}
	var result MoltenRunResult
	err = moltenTabRequest(MoltenRunRpcCommand, req, opts.TimeoutSec*1000, &result)
	if err != nil {
		return err
	}
	if !result.Found {
		return errors.New(formatMoltenUnknownCommand(opts.Command, result.Commands))
	}
	WshExitCode = result.ExitCode
	if opts.Json {
		out := map[string]any{"command": opts.Command, "output": result.Output, "exitcode": result.ExitCode}
		if result.Error != "" {
			out["error"] = result.Error
		}
		return moltenWriteJson(out)
	}
	if result.Output != "" {
		WriteStdout("%s", result.Output)
		if !strings.HasSuffix(result.Output, "\n") {
			WriteStdout("\n")
		}
	}
	if result.Error != "" {
		WriteStderr("molten: %s: %s\n", opts.Command, result.Error)
	}
	return nil
}

func formatMoltenUnknownCommand(command string, available []string) string {
	if len(available) == 0 {
		return fmt.Sprintf("unknown command %q; no mod command is available (built-in: mod, help)", command)
	}
	return fmt.Sprintf("unknown command %q; available: %s (built-in: mod, help)", command, strings.Join(available, ", "))
}
