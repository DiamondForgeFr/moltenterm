// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// `molten browser ...` (#2596, FR-BRW-008, #3044, FR-BRW-029): every tool of MoltenTerm's browser server for an agent that
// can run a command, whether or not its MCP server runs. Each command is built from a binding of pkg/molten/mcpbrowser
// (its arguments, its flags and its help come from the tool's own definition) and sends one call of that tool to
// wavesrv, which runs the tool's code as it does for the MCP server, with the same scope, permissions, Take over and Stop
// and questions to the developer. Only a local page, which no tool opens, goes the way `molten open` sends it: queued in
// the browser panel, which asks the developer before it loads the file. A picture is a file wavesrv wrote, whose path the
// command prints, never bytes on the terminal.

const (
	// Longer than wavesrv's own limit on a call (a 2-minute site permission wait, then a page load), like the MCP servers'.
	moltenBrowserCliTimeoutMs = 200000

	// The tool a command was built from, for the guard test.
	moltenBrowserToolAnnotation = "molten:tool"

	// The command a hand-written command of the group stands for, for the guard test.
	moltenBrowserOnlyAnnotation = "molten:cli-only"

	moltenBrowserSchemeRefused = "Only http and https pages and existing local files can be opened"

	// A batch is a few hundred steps at most; a file past this is not one.
	moltenBrowserMaxBatchBytes = 4 << 20
)

var moltenBrowserCmd = &cobra.Command{
	Use:   mcpbrowser.CliGroup,
	Short: "drive MoltenTerm's browser panel from a shell, with no MCP server: open, find, click, type, screenshot, read",
	Long: "Drive the browser panel next to this terminal from a shell: every tool of MoltenTerm's browser server, for an agent\n" +
		"that can run a command (Claude Code, Codex, Kimi Code and any other), whether or not its MCP server runs. Run molten\n" +
		"browser list to see what you hold, then open, find, click, type, screenshot and read. A screenshot is written to a file\n" +
		"whose path is printed: read it, then run molten browser forget with the path. Details: mt-browser.md, in the folder\n" +
		"molten docs prints.",
	Args: cobra.NoArgs,
	RunE: func(cmd *cobra.Command, args []string) error {
		return cmd.Help()
	},
}

func init() {
	moltenCmd.AddCommand(moltenBrowserCmd)
	for _, b := range mcpbrowser.CliBindings() {
		if b.Existing || !strings.HasPrefix(b.Command, mcpbrowser.CliGroup+" ") {
			continue
		}
		moltenBrowserCmd.AddCommand(makeMoltenBrowserCommand(b))
	}
	for _, only := range mcpbrowser.CliOnlyCommands() {
		moltenBrowserCmd.AddCommand(makeMoltenBrowserOnlyCommand(only))
	}
}

func makeMoltenBrowserCommand(b mcpbrowser.CliBinding) *cobra.Command {
	min, max := mcpbrowser.CliArity(b)
	args := cobra.RangeArgs(min, max)
	if max < 0 {
		args = cobra.MinimumNArgs(min)
	}
	cmd := &cobra.Command{
		Use:   mcpbrowser.CliUse(b),
		Short: b.Short,
		Long: b.Short + ".\n\nThis runs the tool " + b.Tool + " of MoltenTerm's browser server without an MCP server, with the same rules: only your own\n" +
			"tabs and the ones the developer shared with you, in this workspace; the first action on a site asks the developer;\n" +
			"what a page says comes back inside a notice that it is not from the user. Text that starts with a dash goes after --.\n" +
			"Details: mt-browser.md in the folder molten docs prints.",
		Args:        args,
		RunE:        moltenWrap(func(cmd *cobra.Command, args []string) error { return moltenBrowserRun(b, cmd, args) }),
		PreRunE:     moltenBrowserPreRun,
		Annotations: map[string]string{moltenBrowserToolAnnotation: b.Tool},
	}
	for _, f := range b.Flags {
		switch mcpbrowser.CliFlagKind(b, f) {
		case "bool":
			cmd.Flags().Bool(f.Name, false, mcpbrowser.CliFlagUsage(b, f))
		default:
			cmd.Flags().String(f.Name, "", mcpbrowser.CliFlagUsage(b, f))
		}
	}
	if mcpbrowser.CliTakesTab(b) {
		cmd.Flags().String(moltenBrowserTabFlag, "", moltenBrowserTabUsage(b))
	}
	if b.Pictures {
		cmd.Flags().Bool(mcpbrowser.CliForgetAfterReadFlag, false,
			"have MoltenTerm delete the picture file at a molten browser command you run once it is a minute old, so after you have read it")
	}
	cmd.Flags().BoolVar(&moltenJson, "json", false, "print the result as JSON")
	return cmd
}

const moltenBrowserTabFlag = "tab"

func moltenBrowserTabUsage(b mcpbrowser.CliBinding) string {
	if b.Tool == mcpbrowser.ToolBatch {
		return "the tab of the steps that name none (a step's own tabId wins)"
	}
	return "the number of the tab, as molten browser list shows it (default: your latest tab)"
}

// moltenBrowserFlags are the flags the caller set, by name, the way mcpbrowser.CliArgs takes them: a switch is "true".
func moltenBrowserFlags(b mcpbrowser.CliBinding, cmd *cobra.Command) map[string]string {
	set := map[string]string{}
	names := []string{moltenBrowserTabFlag}
	for _, f := range b.Flags {
		names = append(names, f.Name)
	}
	for _, name := range names {
		flag := cmd.Flags().Lookup(name)
		if flag == nil || !flag.Changed {
			continue
		}
		set[name] = flag.Value.String()
	}
	return set
}

// makeMoltenBrowserOnlyCommand builds a command that has no tool of the server: the one thing only the command line has.
func makeMoltenBrowserOnlyCommand(only mcpbrowser.CliOnly) *cobra.Command {
	b := mcpbrowser.CliBinding{Command: only.Command, Short: only.Short, Args: only.Args}
	min, max := mcpbrowser.CliArity(b)
	args := cobra.RangeArgs(min, max)
	if max < 0 {
		args = cobra.MinimumNArgs(min)
	}
	cmd := &cobra.Command{
		Use:   mcpbrowser.CliUse(b),
		Short: only.Short,
		Long: only.Short + ".\n\nA picture that molten browser " + mcpbrowser.CliPictureCommandWords() + " wrote is a file in a folder MoltenTerm keeps for this terminal's\n" +
			"session. Read it, then forget it: MoltenTerm deletes what you forgot at once, what you left after 10 minutes, and\n" +
			"the whole folder when the session ends. Only files molten browser printed can be forgotten.",
		Args:        args,
		RunE:        moltenWrap(func(cmd *cobra.Command, args []string) error { return moltenBrowserForget(cmd, args) }),
		PreRunE:     moltenBrowserPreRun,
		Annotations: map[string]string{moltenBrowserOnlyAnnotation: only.Command},
	}
	for _, s := range only.Switches {
		cmd.Flags().Bool(s.Name, false, s.Usage)
	}
	cmd.Flags().BoolVar(&moltenJson, "json", false, "print the result as JSON")
	return cmd
}

func moltenBrowserForget(cmd *cobra.Command, files []string) error {
	token, err := moltenBrowserToken()
	if err != nil {
		return err
	}
	all, _ := cmd.Flags().GetBool(mcpbrowser.CliForgetAllFlag)
	// wavesrv does not know the terminal's folder, and a picture is kept under its absolute path.
	paths, err := moltenBrowserAbsPaths(files)
	if err != nil {
		return err
	}
	resp, err := moltenBrowserSend(mcpbrowser.CliForgetCommand, mcpbrowser.CliForgetRequest{Token: token, Files: paths, All: all},
		&wshrpc.RpcOpts{Route: mcpbrowser.RouteId, Timeout: moltenBrowserCliTimeoutMs})
	if err != nil {
		return fmt.Errorf("%s", strings.TrimSpace(err.Error()))
	}
	var result mcpbrowser.CliForgetResult
	if err := utilfn.ReUnmarshal(&result, resp); err != nil {
		return fmt.Errorf("unreadable answer from MoltenTerm: %v", err)
	}
	if moltenJson {
		return moltenWriteJson(result)
	}
	text := fmt.Sprintf("Forgot %d picture(s).", result.Forgotten)
	if result.Gone > 0 {
		text += fmt.Sprintf(" %d were already gone.", result.Gone)
	}
	WriteStdout("%s\n", text)
	return nil
}

func moltenBrowserAbsPaths(files []string) ([]string, error) {
	var rtn []string
	for _, f := range files {
		abs, err := filepath.Abs(f)
		if err != nil {
			return nil, fmt.Errorf("%q is not a path of a picture", f)
		}
		rtn = append(rtn, abs)
	}
	return rtn, nil
}

func moltenBrowserToken() (string, error) {
	token := os.Getenv(wshutil.WaveJwtTokenVarName)
	if token == "" {
		return "", fmt.Errorf("%s", mcpbrowser.ErrNotInMoltenTerm)
	}
	return token, nil
}

// moltenBrowserPreRun answers outside a MoltenTerm terminal with the sentence the MCP tools answer there.
func moltenBrowserPreRun(cmd *cobra.Command, args []string) error {
	if _, err := moltenBrowserToken(); err != nil {
		return err
	}
	return preRunSetupRpcClient(cmd, args)
}

// moltenBrowserSend is how a request reaches wavesrv, which the tests replace.
var moltenBrowserSend = func(command string, data any, opts *wshrpc.RpcOpts) (any, error) {
	return RpcClient.SendRpcRequest(command, data, opts)
}

// moltenBrowserCallTool sends one call of a tool to wavesrv, which finds the terminal's session from its token.
func moltenBrowserCallTool(tool string, input json.RawMessage, forgetAfterRead bool) (mcpbrowser.CallResult, error) {
	var result mcpbrowser.CallResult
	token, err := moltenBrowserToken()
	if err != nil {
		return result, err
	}
	resp, err := moltenBrowserSend(mcpbrowser.CliCommand, mcpbrowser.CliRequest{Token: token, Tool: tool, Args: input, ForgetAfterRead: forgetAfterRead},
		&wshrpc.RpcOpts{Route: mcpbrowser.RouteId, Timeout: moltenBrowserCliTimeoutMs})
	if err != nil {
		return result, fmt.Errorf("%s", strings.TrimSpace(err.Error()))
	}
	if err := utilfn.ReUnmarshal(&result, resp); err != nil {
		return result, fmt.Errorf("unreadable answer from MoltenTerm: %v", err)
	}
	return result, nil
}

func moltenBrowserCall(tool string, input json.RawMessage, forgetAfterRead bool) (mcpbrowser.CliView, error) {
	result, err := moltenBrowserCallTool(tool, input, forgetAfterRead)
	if err != nil {
		return mcpbrowser.CliView{}, err
	}
	return mcpbrowser.CliViewOf(tool, result)
}

// moltenBrowserLatestTab is the tab a command takes when none is named: the newest one the terminal's session holds.
func moltenBrowserLatestTab() (int64, error) {
	result, err := moltenBrowserCallTool(mcpbrowser.ToolTabsContext, json.RawMessage(`{}`), false)
	if err != nil {
		return 0, err
	}
	if result.IsError {
		_, err := mcpbrowser.CliViewOf(mcpbrowser.ToolTabsContext, result)
		return 0, err
	}
	var data mcpbrowser.ContextData
	if err := json.Unmarshal(result.Data, &data); err != nil {
		return 0, fmt.Errorf("unreadable answer from MoltenTerm: %v", err)
	}
	tab, ok := mcpbrowser.LatestTab(data.Tabs)
	if !ok {
		return 0, fmt.Errorf("%s", mcpbrowser.ErrNoTab)
	}
	return tab, nil
}

func moltenBrowserPrint(view mcpbrowser.CliView) error {
	if moltenJson {
		return moltenWriteJson(view.Json)
	}
	WriteStdout("%s\n", strings.TrimRight(view.Text, "\n"))
	return nil
}

func moltenBrowserRun(b mcpbrowser.CliBinding, cmd *cobra.Command, args []string) error {
	flags := moltenBrowserFlags(b, cmd)
	forget := false
	if b.Pictures {
		forget, _ = cmd.Flags().GetBool(mcpbrowser.CliForgetAfterReadFlag)
	}
	if b.Tool == mcpbrowser.ToolTabsCreate {
		return moltenBrowserOpen(b, args[0], flags)
	}
	args, err := moltenBrowserReadFiles(b, args)
	if err != nil {
		return err
	}
	args, flags, err = moltenBrowserDefaultTab(b, args, flags)
	if err != nil {
		return err
	}
	input, err := mcpbrowser.CliArgs(b, args, flags)
	if err != nil {
		return err
	}
	view, err := moltenBrowserCall(b.Tool, input, forget)
	if err != nil {
		return err
	}
	return moltenBrowserPrint(view)
}

// moltenBrowserReadFiles replaces a file argument (the steps of a batch) by what the file holds: the standard input
// when it is - or when no file is given.
func moltenBrowserReadFiles(b mcpbrowser.CliBinding, args []string) ([]string, error) {
	for i, arg := range b.Args {
		if !arg.File {
			continue
		}
		var reader io.Reader = os.Stdin
		if i < len(args) && args[i] != "-" {
			file, err := os.Open(args[i])
			if err != nil {
				return nil, fmt.Errorf("cannot read the batch file %s: %v", args[i], err)
			}
			defer file.Close()
			reader = file
		}
		raw, err := io.ReadAll(io.LimitReader(reader, moltenBrowserMaxBatchBytes+1))
		if err != nil {
			return nil, fmt.Errorf("cannot read the batch: %v", err)
		}
		if len(raw) > moltenBrowserMaxBatchBytes {
			return nil, fmt.Errorf("the batch is larger than %d MB: split it", moltenBrowserMaxBatchBytes>>20)
		}
		rest := append([]string{}, args...)
		if i < len(rest) {
			rest[i] = string(raw)
		} else {
			rest = append(rest, string(raw))
		}
		return rest, nil
	}
	return args, nil
}

// moltenBrowserDefaultTab gives a command that acts on a tab and names none your latest one: as the argument when the
// command has one, else as --tab.
func moltenBrowserDefaultTab(b mcpbrowser.CliBinding, args []string, flags map[string]string) ([]string, map[string]string, error) {
	if !mcpbrowser.CliDefaultsToLatestTab(b) || flags[moltenBrowserTabFlag] != "" {
		return args, flags, nil
	}
	index := mcpbrowser.CliTabArg(b)
	if index >= 0 && len(args) > index {
		return args, flags, nil
	}
	tab, err := moltenBrowserLatestTab()
	if err != nil {
		return nil, nil, err
	}
	word := strconv.FormatInt(tab, 10)
	if index >= 0 && len(args) == index {
		return append(append([]string{}, args...), word), flags, nil
	}
	withTab := map[string]string{}
	for k, v := range flags {
		withTab[k] = v
	}
	withTab[moltenBrowserTabFlag] = word
	return args, withTab, nil
}

// A page's address, as `molten open` reads one: a scheme is written out, a bare host is an address (localhost gets http).
var moltenBrowserSchemeRe = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9+.-]*://`)
var moltenBrowserDriveRe = regexp.MustCompile(`^[a-zA-Z]:[\\/]`)

// moltenBrowserTarget tells what open was asked for: a web address, which the tool opens, or a local file, which
// the developer confirms in the panel (file is its file: address then).
func moltenBrowserTarget(arg string) (page string, file string, err error) {
	text := strings.TrimSpace(arg)
	lower := strings.ToLower(text)
	switch {
	case text == "":
		return "", "", fmt.Errorf("say which page to open: a web address or a file")
	case strings.HasPrefix(lower, "file:"):
		path, err := moltenBrowserFilePath(text)
		if err != nil {
			return "", "", err
		}
		file, err = moltenBrowserLocalFile(path)
		return "", file, err
	case strings.HasPrefix(lower, "about:") || strings.HasPrefix(lower, "data:") || strings.HasPrefix(lower, "javascript:"):
		return "", "", fmt.Errorf("%s", moltenBrowserSchemeRefused)
	case moltenBrowserSchemeRe.MatchString(text):
		if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
			return "", "", fmt.Errorf("%s", moltenBrowserSchemeRefused)
		}
		return text, "", nil
	case moltenBrowserLooksLikePath(text):
		file, err = moltenBrowserLocalFile(text)
		return "", file, err
	}
	return moltenPageUrl(text), "", nil
}

func moltenBrowserLooksLikePath(text string) bool {
	for _, prefix := range []string{"/", "./", "../", "~/", `.\`, `..\`, `~\`, `\\`} {
		if strings.HasPrefix(text, prefix) {
			return true
		}
	}
	if moltenBrowserDriveRe.MatchString(text) {
		return true
	}
	info, err := os.Stat(text)
	return err == nil && info.Mode().IsRegular()
}

// moltenBrowserFilePath is the path a file: address names, on this computer's own files only.
func moltenBrowserFilePath(text string) (string, error) {
	parsed, err := url.Parse(text)
	if err != nil || (parsed.Host != "" && !strings.EqualFold(parsed.Host, "localhost")) || parsed.Path == "" {
		return "", fmt.Errorf("a file address must name a file of this computer: file:///path/to/page.html")
	}
	path := parsed.Path
	if runtime.GOOS == "windows" && moltenBrowserDriveRe.MatchString(strings.TrimPrefix(path, "/")) {
		path = strings.TrimPrefix(path, "/")
	}
	return path, nil
}

// moltenBrowserLocalFile checks that the path is a file that exists and returns its file: address.
func moltenBrowserLocalFile(path string) (string, error) {
	if path == "~" || strings.HasPrefix(path, "~/") || strings.HasPrefix(path, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("cannot find your home folder: %v", err)
		}
		path = filepath.Join(home, path[1:])
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", fmt.Errorf("%s is not a path: %v", path, err)
	}
	info, err := os.Stat(abs)
	if err != nil || !info.Mode().IsRegular() {
		return "", fmt.Errorf("%s is not a file that exists: only a web address or an existing file opens", path)
	}
	slashed := filepath.ToSlash(abs)
	if !strings.HasPrefix(slashed, "/") {
		slashed = "/" + slashed
	}
	return (&url.URL{Scheme: "file", Path: slashed}).String(), nil
}

func moltenBrowserOpen(b mcpbrowser.CliBinding, arg string, flags map[string]string) error {
	page, file, err := moltenBrowserTarget(arg)
	if err != nil {
		return err
	}
	if file != "" {
		return moltenBrowserOpenLocal(file, flags["new-tab"] == "true")
	}
	input, err := mcpbrowser.CliArgs(b, []string{page}, flags)
	if err != nil {
		return err
	}
	view, err := moltenBrowserCall(b.Tool, input, false)
	if err != nil {
		return err
	}
	return moltenBrowserPrint(view)
}

// moltenBrowserOpenLocal queues a local file in the browser panel as `molten open` does: the panel loads it only once the
// developer confirms it there, naming the file. It is theirs to confirm and no tab of the session: no tool reads it.
func moltenBrowserOpenLocal(file string, newTab bool) error {
	tabId := getTabIdFromEnv()
	if tabId == "" {
		return fmt.Errorf("%s", mcpbrowser.ErrNotInMoltenTerm)
	}
	panel, reused, err := openInMoltenTerm(tabId, file, newTab)
	if err != nil {
		return err
	}
	text := fmt.Sprintf("Opened %s in MoltenTerm's browser (panel block:%s). The developer confirms a local page in the panel before it loads. "+
		"It has no tab number and no command reads it.", file, panel)
	return moltenBrowserPrint(mcpbrowser.CliView{
		Json: map[string]any{"url": file, "panel": panel, "local": true, "reused": reused, "text": text},
		Text: text,
	})
}
