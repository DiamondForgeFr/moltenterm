// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package termupdate

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/creack/pty"
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"github.com/wavetermdev/waveterm/pkg/util/syncbuf"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
	"golang.org/x/term"
)

// The whole chain of #3197 with real processes: a shell, an agent in its terminal, the real helper as the agent's editor, the
// real process table, the input watch and the route's own handler. The agent is a fake one: this test binary, which does with
// its editor key what Claude Code does.

const (
	fakeAgentDirVarName = "MOLTENTERM_TEST_AGENTDIR"
	// processWait only bounds a failing run.
	processWait = time.Minute
)

func init() {
	testProcess = func() (int, bool) {
		if agenteditor.IsHelper(os.Args[0]) {
			agenteditor.CallWait, agenteditor.TextWait = processWait, processWait
			return agenteditor.Run(os.Args[1:]), true
		}
		if dir := os.Getenv(fakeAgentDirVarName); dir != "" && filepath.Base(os.Args[0]) == "claude" {
			return fakePromptAgent(dir), true
		}
		return 0, false
	}
}

// fakePromptAgent has the text of <dir>/prompt in its prompt. Its editor key writes the prompt to a file, runs $VISUAL on it,
// and takes the file back when the editor ended well (takenBack). It says each prompt it then has on a line of <dir>/prompts.
func fakePromptAgent(dir string) int {
	data, err := os.ReadFile(filepath.Join(dir, "prompt"))
	if err != nil {
		return 1
	}
	prompt := string(data)
	state, err := term.MakeRaw(0)
	if err != nil {
		return 1
	}
	defer term.Restore(0, state)
	if os.WriteFile(filepath.Join(dir, "pid"), []byte(strconv.Itoa(os.Getpid())+"\n"), 0600) != nil {
		return 1
	}
	key := make([]byte, 1)
	for n := 0; ; n++ {
		if _, err := os.Stdin.Read(key); err != nil || key[0] == 'q' {
			return 0
		}
		if string(key) != keyEditor {
			continue
		}
		file := filepath.Join(dir, "prompt-"+strconv.Itoa(n)+".md")
		if os.WriteFile(file, []byte(prompt), 0600) != nil {
			return 1
		}
		term.Restore(0, state)
		editor := exec.Command(os.Getenv("VISUAL"), file)
		editor.Stdin, editor.Stdout, editor.Stderr = os.Stdin, os.Stdout, os.Stderr
		failed := editor.Run()
		term.MakeRaw(0)
		if back, err := os.ReadFile(file); err == nil && failed == nil {
			prompt = takenBack(string(back))
		}
		f, err := os.OpenFile(filepath.Join(dir, "prompts"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
		if err != nil {
			return 1
		}
		f.WriteString(strconv.Quote(prompt) + "\n")
		f.Close()
	}
}

// waitFor polls until read gives something.
func waitFor(t *testing.T, what string, read func() string) string {
	t.Helper()
	for deadline := time.Now().Add(processWait); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		if got := read(); got != "" {
			return got
		}
	}
	t.Fatalf("no %s", what)
	return ""
}

func copyProgram(t *testing.T, from string, to string) {
	t.Helper()
	src, err := os.Open(from)
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	dst, err := os.OpenFile(to, os.O_CREATE|os.O_WRONLY, 0700)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(dst, src); err != nil {
		t.Fatal(err)
	}
	if err := dst.Close(); err != nil {
		t.Fatal(err)
	}
}

// serveRoute answers the helper on the Unix socket of its token with the route's own policy and handler, as the terminal b1.
func serveRoute(t *testing.T, route localroute.Route) (token string) {
	t.Helper()
	// Short path: a Unix socket path must fit in about 100 bytes.
	dir, err := os.MkdirTemp("", "pe")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := filepath.Join(dir, "s.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	serve := func(conn net.Conn) {
		defer conn.Close()
		caller := localroute.Caller{Source: "proc:local", IsLocalTerminal: true, BlockId: "b1", Pid: wshutil.PeerPid(conn)}
		lines := bufio.NewScanner(conn)
		lines.Buffer(nil, 8<<20)
		for lines.Scan() {
			var msg struct {
				Command, ReqId string
				Data           any
			}
			if json.Unmarshal(lines.Bytes(), &msg) != nil {
				return
			}
			resp := map[string]any{"resid": msg.ReqId, "data": map[string]string{}}
			if msg.Command != "authenticate" {
				if !route.Policy.Admits(msg.Command, caller) {
					t.Errorf("%s is refused to the terminal", msg.Command)
					return
				}
				data, err := route.Handler(context.Background(), msg.Command, caller, msg.Data)
				if err != nil {
					t.Errorf("%s: %v", msg.Command, err)
					return
				}
				resp["data"] = data
			}
			out, _ := json.Marshal(resp)
			conn.Write(append(out, '\n'))
		}
	}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go serve(conn)
		}
	}()
	return "e30." + base64.RawURLEncoding.EncodeToString([]byte(`{"sock":`+strconv.Quote(sock)+`,"blockid":"b1"}`)) + ".x"
}

func TestPromptWithTheRealHelper(t *testing.T) {
	const draft = "first line\n\nlook at [Image #2], \"quoted\" <tag> & é\n"
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	agent, helper, mine := filepath.Join(dir, "claude"), filepath.Join(dir, agenteditor.ProgramName), filepath.Join(dir, "mine")
	for path, text := range map[string]string{
		filepath.Join(dir, "prompt"): draft,
		// A script runs under the name of its file, which tells the fake agent and the helper apart.
		mine: "#!/bin/sh\nprintf 'from my editor' > \"$1\"\n",
	} {
		if err := os.WriteFile(path, []byte(text), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(exe, helper); err != nil {
		t.Fatal(err)
	}
	// A file of its own. Not a symbolic link: the agent is found by the name of its process. Not a hard link: macOS may then look
	// for that name in the folder of the test binary, find no file to check there, and kill the agent as it starts.
	copyProgram(t, exe, agent)

	run := molten.AgentRunInfo{BlockId: "b1", Agent: molten.AgentIdClaude, Running: true, State: molten.AgentStateIdle, StateByHook: true}
	s := &service{inputs: makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return run, true }, func(string) bool { return true })}
	var tty pty.Pty
	var shell proctree.Proc
	report := molten.AgentIntegrationReport{BlockId: "b1", Agent: molten.AgentIdClaude, ReadsPrompt: true}
	s.updater = MakeUpdater(Env{
		LoadJob: func(context.Context, string) (*waveobj.Block, *waveobj.Job, error) {
			job := makeJob("", 0, 0)
			job.CmdPid, job.CmdStartTs = int(shell.Pid), shell.StartMs
			return &waveobj.Block{OID: "b1", JobId: "job1", Meta: waveobj.MetaMapType{}}, job, nil
		},
		ReadTable: proctree.Read,
		ReadArgs:  func(int32) (string, []string) { return "", nil },
		Cwd:       func(int32) string { return dir },
		AgentRun:  func(string) (molten.AgentRunInfo, bool) { return run, true },
		SendInput: func(blockId string, data []byte) error {
			s.inputs.input(blockId, data)
			_, err := tty.Write(data)
			return err
		},
		InputState:   s.inputs.state,
		ExpectOwn:    s.inputs.expectOwn,
		PromptKeys:   s.inputs.promptKeys,
		PromptBecame: s.inputs.promptBecame,
		WhenEnded:    whenEnded,
		IsPromptHelper: func(pid int32) bool {
			exe, argv := readProcessArgs(pid)
			return agenteditor.RunsHelper(dir, exe, argv)
		},
		Integration:      func(string) (molten.AgentIntegrationReport, bool) { return report, true },
		RequestInFlight:  func(string) bool { return false },
		RequestsFollowed: func() bool { return true },
		ConversationRest: restOf(companion.RestAtRest),
		Sleep:            time.Sleep,
		Now:              time.Now,
	})
	// However slow the processes are to start.
	s.updater.waits = promptWaits{call: processWait, text: processWait, end: processWait}

	// Interactive: the shell gives each command its own group, in front of its terminal.
	cmd := exec.Command("/bin/sh", "-i")
	cmd.Env = agenteditor.LaunchEnv([]string{"PATH=/usr/bin:/bin", "HOME=" + dir, "VISUAL=" + mine, fakeAgentDirVarName + "=" + dir,
		"WAVETERM_JWT=" + serveRoute(t, s.route())}, helper, 1)
	if tty, err = pty.Start(cmd); err != nil {
		t.Fatal(err)
	}
	screen, drained := syncbuf.MakeSyncBuffer(), make(chan struct{})
	go func() {
		defer close(drained)
		io.Copy(screen, tty)
	}()
	t.Cleanup(func() {
		if t.Failed() {
			t.Logf("the terminal showed %q", screen.String())
		}
		// The end of the shell hangs up on the agent, should it still be there.
		tty.Write([]byte("q\nexit\n"))
		cmd.Process.Kill()
		cmd.Wait()
		tty.Close()
		<-drained
	})
	if _, err := tty.Write([]byte("'" + agent + "'\n")); err != nil {
		t.Fatal(err)
	}
	pid := waitFor(t, "agent", func() string {
		data, _ := os.ReadFile(filepath.Join(dir, "pid"))
		if !strings.HasSuffix(string(data), "\n") {
			return ""
		}
		return strings.TrimSpace(string(data))
	})
	report.Pid, _ = strconv.Atoi(pid)
	table, err := proctree.Read()
	if err != nil {
		t.Skipf("no process table here: %v", err)
	}
	shell = *table.Get(int32(cmd.Process.Pid))

	// prompts are those the agent had after each of its n first editors.
	prompts := func(n int) []string {
		t.Helper()
		lines := waitFor(t, "prompt", func() string {
			data, _ := os.ReadFile(filepath.Join(dir, "prompts"))
			if strings.Count(string(data), "\n") < n {
				return ""
			}
			return string(data)
		})
		var rtn []string
		for _, line := range strings.Split(strings.TrimSpace(lines), "\n") {
			text, err := strconv.Unquote(line)
			if err != nil {
				t.Fatal(err)
			}
			rtn = append(rtn, text)
		}
		return rtn
	}
	ctx := context.Background()
	read := func(want string) {
		t.Helper()
		if out := s.updater.ReadPrompt(ctx, "b1"); out.Result != PromptText || out.Text != want {
			t.Fatalf("read %s, %q, want %q", out, out.Text, want)
		}
	}

	held := strings.TrimSuffix(draft, "\n")
	read(held)
	const text = "another text [Image #2]\nof two lines, é"
	if out := s.updater.RewritePrompt(ctx, "b1", draft, text); out.Result != PromptWritten {
		t.Fatalf("rewrite: %s", out)
	}
	if got := prompts(2); len(got) != 2 || got[0] != held || got[1] != text {
		t.Fatalf("the prompt was %q", got)
	}
	if in := s.inputs.state("b1"); !in.Known || !in.Draft || !in.Foreign {
		t.Errorf("the watch after the rewrite: %+v", in)
	}
	if out := s.updater.RewritePrompt(ctx, "b1", draft, "lost"); out.Result != PromptRefused || out.Reason != PromptReasonChanged || out.Text != text {
		t.Fatalf("a stale rewrite: %s", out)
	}
	if got := prompts(3); got[2] != text {
		t.Fatalf("the prompt became %q", got[2])
	}

	// The developer's own key opens their editor.
	if _, err := tty.Write([]byte(keyEditor)); err != nil {
		t.Fatal(err)
	}
	if got := prompts(4); got[3] != "from my editor" {
		t.Fatalf("after the developer's key: %q", got[3])
	}
	read("from my editor")
}
