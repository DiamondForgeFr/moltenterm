// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package agenteditor

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/creack/pty"
)

const (
	// callerVarName: this test binary is a program that starts its editor on the last of its arguments, as it says.
	callerVarName   = "FAKE_CALLER"
	callerDirect    = "direct"
	callerWithShell = "shell"
	// childrenFileVarName: the helper writes in this file whether it has or had a child as the editor takes its place.
	childrenFileVarName = "FAKE_CHILDREN_FILE"
	// waiterVarName: it is a program that says it runs, and ends with its input.
	waiterVarName = "FAKE_WAITER"
)

// The helper is this test binary, started under its name as an agent starts it. So are the programs around it.
func TestMain(m *testing.M) {
	if IsHelper(os.Args[0]) {
		if file := os.Getenv(childrenFileVarName); file != "" {
			replaceProcess = func(program string, argv []string, env []string) error {
				if err := tellChildren(file); err != nil {
					return err
				}
				return syscall.Exec(program, argv, env)
			}
		}
		os.Exit(Run(os.Args[1:]))
	}
	if how := os.Getenv(callerVarName); how != "" {
		os.Exit(startsItsEditor(how, os.Args[len(os.Args)-1]))
	}
	if os.Getenv(waiterVarName) != "" {
		fmt.Println("running")
		io.Copy(io.Discard, os.Stdin)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// tellChildren asks the system, which counts what the children that ended used, whoever started them.
func tellChildren(file string) error {
	var ended syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_CHILDREN, &ended); err != nil {
		return err
	}
	_, err := syscall.Wait4(-1, nil, syscall.WNOHANG, nil)
	return os.WriteFile(file, fmt.Appendf(nil, "ended %v, left %v", ended != syscall.Rusage{}, err != syscall.ECHILD), 0600)
}

func startsItsEditor(how string, file string) int {
	cmd := exec.Command(os.Getenv("VISUAL"), file)
	if how == callerWithShell {
		// More than one command, so that the shell stays.
		cmd = exec.Command("/bin/sh", "-c", `"$VISUAL" "$1"; exit $?`, "sh", file)
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, callerVarName+"=") {
			cmd.Env = append(cmd.Env, kv)
		}
	}
	err := cmd.Run()
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return ee.ExitCode()
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 120
	}
	return 0
}

const draft = "first line\n\nthird [Image #2] line, \"quoted\" <tag> & $HOME\n" + "a pasted line\n"

type bench struct {
	t      *testing.T
	dir    string
	helper string
	file   string
	// seen: what an editor of the bench wrote, one argument per line after its name.
	seen string
	// pid gets the process run started.
	pid chan int
}

func makeBench(t *testing.T) *bench {
	t.Helper()
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	b := &bench{t: t, dir: dir, helper: filepath.Join(dir, ProgramName), file: filepath.Join(dir, "prompt.md"), seen: filepath.Join(dir, "seen"), pid: make(chan int, 100)}
	if err := os.Symlink(exe, b.helper); err != nil {
		t.Fatal(err)
	}
	b.writeFile(b.file, draft, 0600)
	return b
}

func (b *bench) writeFile(path string, text string, perm os.FileMode) {
	b.t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		b.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), perm); err != nil {
		b.t.Fatal(err)
	}
}

// editor is a program that says how it was started and ends with code.
func (b *bench) editor(name string, code int) string {
	path := filepath.Join(b.dir, name)
	b.writeFile(path, fmt.Sprintf("#!/bin/sh\nprintf '%%s\\n' %q \"$@\" > %q\nprintf 'visual=%%s\\n' \"${VISUAL-unset}\" >> %q\nexit %d\n",
		filepath.Base(name), b.seen, b.seen, code), 0755)
	return path
}

// env is the environment of an agent started with the helper from one that holds vars. parent: the agent is this test.
func (b *bench) env(parent bool, vars ...string) []string {
	pid := 1
	if parent {
		pid = os.Getpid()
	}
	return LaunchEnv(append([]string{"PATH=" + filepath.Join(b.dir, "bin") + ":/usr/bin:/bin", "HOME=" + b.dir}, vars...), b.helper, pid)
}

// run starts the helper on a terminal of its own, as an agent does, and returns its exit code and what it wrote there.
func (b *bench) run(env []string, args ...string) (int, string) {
	b.t.Helper()
	return b.start(b.helper, env, args...)
}

func (b *bench) start(program string, env []string, args ...string) (int, string) {
	b.t.Helper()
	cmd := exec.Command(program, args...)
	cmd.Env = env
	tty, err := pty.Start(cmd)
	if err != nil {
		b.t.Fatal(err)
	}
	defer tty.Close()
	b.pid <- cmd.Process.Pid
	out, _ := io.ReadAll(tty)
	return exitCode(b.t, cmd.Wait()), string(out)
}

func exitCode(t *testing.T, err error) int {
	t.Helper()
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		if !ee.Exited() {
			t.Errorf("ended by a signal: %v", ee)
		}
		return ee.ExitCode()
	}
	if err != nil {
		t.Fatal(err)
	}
	return 0
}

func (b *bench) started() []string {
	data, err := os.ReadFile(b.seen)
	if err != nil {
		return nil
	}
	return strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
}

func (b *bench) text() string {
	b.t.Helper()
	data, err := os.ReadFile(b.file)
	if err != nil {
		b.t.Fatal(err)
	}
	return string(data)
}

// AC-4: with no request pending, the developer's own editor runs, with the same arguments and exit code.
func TestTheDevelopersEditorRuns(t *testing.T) {
	b := makeBench(t)
	mine := b.editor("mine", 7)
	other := b.editor("other", 3)
	spaced := b.editor("with blank/ed", 5)
	wrapper := filepath.Join(b.dir, "wrapper")
	b.writeFile(wrapper, fmt.Sprintf("#!/bin/sh\nexec %s \"$@\"\n", b.helper), 0755)
	// The system's default: a name that is not in the bench would start the real editor of the computer, and wait for a person.
	fallback := "vi"
	if runtime.GOOS == "linux" {
		fallback = "editor"
	}
	b.editor("bin/"+fallback, 9)
	for _, tc := range []struct {
		name   string
		vars   []string
		parent bool
		want   []string
		code   int
	}{
		{"VISUAL", []string{"VISUAL=" + mine, "EDITOR=" + other}, true, []string{"mine", "+3", b.file, "visual=" + mine}, 7},
		{"EDITOR alone", []string{"EDITOR=" + other}, true, []string{"other", "+3", b.file, "visual=unset"}, 3},
		{"an empty VISUAL", []string{"VISUAL=", "EDITOR=" + other}, true, []string{"other", "+3", b.file, "visual="}, 3},
		{"arguments and quotes", []string{"VISUAL=" + mine + ` --wait "two words" 'a "b"'`}, false,
			[]string{"mine", "--wait", "two words", `a "b"`, "+3", b.file, "visual=" + mine + ` --wait "two words" 'a "b"'`}, 7},
		{"a variable in front", []string{"EDITOR=WHERE=here " + mine}, false, []string{"mine", "+3", b.file, "visual=unset"}, 7},
		{"a quoted path with a blank", []string{"EDITOR='" + spaced + "' -x"}, false, []string{"ed", "-x", "+3", b.file, "visual=unset"}, 5},
		{"a bare path with a blank", []string{"EDITOR=" + spaced}, false, []string{"ed", "+3", b.file, "visual=unset"}, 5},
		{"the helper remembered as VISUAL", []string{"VISUAL=" + b.helper, "EDITOR=" + other}, false, []string{"other", "+3", b.file, "visual=unset"}, 3},
		{"the helper as EDITOR", []string{"EDITOR=" + b.helper}, false, []string{fallback, "+3", b.file, "visual=unset"}, 9},
		{"an editor that leads back to the helper", []string{"EDITOR=" + wrapper}, false, []string{fallback, "+3", b.file, "visual=unset"}, 9},
	} {
		os.Remove(b.seen)
		code, out := b.run(b.env(tc.parent, tc.vars...), "+3", b.file)
		if got := b.started(); code != tc.code || !slices.Equal(got, tc.want) {
			t.Errorf("%s: exit %d, started %q (%s), want %d, %q", tc.name, code, got, out, tc.code, tc.want)
		}
		if b.text() != draft {
			t.Errorf("%s: the file changed", tc.name)
		}
	}
}

// Claude Code gives `code` and `subl` the argument that makes them wait; another program runs them as they are.
func TestTheAgentsFormOfAnEditor(t *testing.T) {
	has := func(names ...string) func(string) bool {
		return func(program string) bool { return slices.Contains(names, program) }
	}
	for _, tc := range []struct {
		env    []string
		agent  bool
		looped bool
		has    []string
		want   string
		// asked: who calls makes a difference.
		asked bool
	}{
		{[]string{"VISUAL=code"}, true, false, nil, "code -w", true},
		{[]string{"VISUAL=code"}, false, false, nil, "code", true},
		{[]string{"EDITOR=subl"}, true, false, nil, "subl --wait", true},
		{[]string{"VISUAL=code --new-window"}, true, false, nil, "code --new-window", false},
		{[]string{"VISUAL=vim"}, true, false, nil, "vim", false},
		{nil, true, false, []string{"code", "vi"}, "code -w", true},
		{nil, true, false, []string{"vi", "nano"}, "vi", true},
		{nil, false, false, []string{"code", "nano"}, "nano", true},
		{[]string{"EDITOR=mine"}, false, true, []string{"vi"}, "vi", true},
		{nil, false, false, nil, "", true},
	} {
		asked := false
		agent := func() bool {
			asked = true
			return tc.agent
		}
		if got := editorCommand(tc.env, agent, tc.looped, has(tc.has...)); got != tc.want || asked != tc.asked {
			t.Errorf("%q agent=%v looped=%v has %q: %q (asked %v), want %q", tc.env, tc.agent, tc.looped, tc.has, got, asked, tc.want)
		}
	}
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

// The developer's `code` waits for the file to close whatever became of the process the launcher started: an agent that
// started itself again, one behind a script, one started from another agent's shell. A program of its shell gets it as it is.
// wavesrv is closed in half of them: it has no part in this.
func TestTheEditorWaitsForEveryClaude(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// One copy, moved to the place of each caller in turn. Never a second hard link of the test binary: macOS may look for one
	// name in the folder of the other, find no file to check there, and kill the program as it starts.
	caller := filepath.Join(t.TempDir(), "caller")
	copyProgram(t, exe, caller)
	s := startWavesrv(t, func(string, json.RawMessage) any { return CallAnswer{Do: DoEditor} })
	for _, tc := range []struct {
		name string
		// program is where the caller is; how it starts its editor; script: what starts it; args come before the file.
		program string
		how     string
		script  string
		args    []string
		waits   bool
	}{
		{name: "another process than the launcher's", program: "claude", how: callerDirect, waits: true},
		{name: "through a shell", program: "claude", how: callerWithShell, waits: true},
		{name: "a version's own file", program: "share/claude/versions/2.1.358", how: callerDirect, waits: true},
		{name: "behind a script", program: "real/claude", how: callerDirect, script: "claude", waits: true},
		{name: "npm's, in node", program: "node", how: callerDirect, args: []string{"/lib/node_modules/@anthropic-ai/claude-code/cli.js"}, waits: true},
		{name: "another program", program: "crontab", how: callerDirect},
		{name: "another program through a shell", program: "crontab", how: callerWithShell},
		{name: "another program in node", program: "node", how: callerDirect, args: []string{"/lib/tool.js"}},
	} {
		for _, token := range []string{s.tokenVar(), "WAVETERM_JWT="} {
			b := makeBench(t)
			b.editor("bin/code", 4)
			program := filepath.Join(b.dir, tc.program)
			if err := os.MkdirAll(filepath.Dir(program), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.Rename(caller, program); err != nil {
				t.Fatal(err)
			}
			caller = program
			started := program
			if tc.script != "" {
				started = filepath.Join(b.dir, tc.script)
				b.writeFile(started, fmt.Sprintf("#!/bin/sh\n%q \"$@\"\nexit $?\n", program), 0755)
			}
			env := append(b.env(false, "VISUAL=code"), callerVarName+"="+tc.how, token)
			code, out := b.start(started, env, append(slices.Clone(tc.args), b.file)...)
			want := []string{"code", b.file, "visual=code"}
			if tc.waits {
				want = []string{"code", "-w", b.file, "visual=code"}
			}
			if got := b.started(); code != 4 || !slices.Equal(got, want) {
				t.Errorf("%s: exit %d, started %q (%s), want %q", tc.name, code, got, out, want)
			}
		}
	}
}

// The helper starts no child before the editor replaces it, even to learn who called (`code` makes it ask): macOS can kill the
// editor as it starts when the end of a child comes in at that moment.
func TestNoChildOnTheWayToTheEditor(t *testing.T) {
	s := startWavesrv(t, func(string, json.RawMessage) any { return CallAnswer{Do: DoEditor} })
	b := makeBench(t)
	b.editor("bin/code", 4)
	children := filepath.Join(b.dir, "children")
	code, out := b.run(append(b.env(false, "VISUAL=code", s.tokenVar()), childrenFileVarName+"="+children), b.file)
	got, err := os.ReadFile(children)
	if code != 4 || err != nil || string(got) != "ended false, left false" || len(s.got()) != 1 {
		t.Errorf("exit %d (%s), children: %q (%v), calls %q", code, out, got, err, s.got())
	}
}

// A process is read as it was started: a name with blanks, several arguments, an empty one. The names differ by their length,
// which is what the system pads.
func TestReadProgram(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(t.TempDir(), "a folder")
	if err := os.Mkdir(dir, 0755); err != nil {
		t.Fatal(err)
	}
	for n := range 8 {
		name := filepath.Join(dir, "a name"+strings.Repeat("x", n))
		if err := os.Symlink(exe, name); err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(name, "two words", "", "--last=é")
		cmd.Env = []string{waiterVarName + "=1", "OTHER=a secret"}
		stdin, err := cmd.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		stdout, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		line, err := bufio.NewReader(stdout).ReadString('\n')
		p, ok := readProgram(cmd.Process.Pid)
		stdin.Close()
		if werr := cmd.Wait(); err != nil || werr != nil {
			t.Fatalf("the process said %q (%v) and ended with %v", line, err, werr)
		}
		if !ok || p.parent != os.Getpid() || !slices.Equal(p.args, cmd.Args) {
			t.Errorf("read %v, parent %d, %q, want %d, %q", ok, p.parent, p.args, os.Getpid(), cmd.Args)
		}
		if p, ok := readProgram(cmd.Process.Pid); ok {
			t.Errorf("a process that ended is read: %q", p.args)
		}
	}
}

// AC-4: a `git commit` in the agent's shell, which has no terminal there, gets the developer's editor.
func TestGitCommitGetsTheDevelopersEditor(t *testing.T) {
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("no git")
	}
	b := makeBench(t)
	s := startWavesrv(t, func(string, json.RawMessage) any {
		t.Error("the editor of a command with no terminal was asked about")
		return CallAnswer{Do: DoLeave}
	})
	editor := filepath.Join(b.dir, "msg")
	b.writeFile(editor, "#!/bin/sh\nprintf 'written by the editor\\n' > \"$1\"\n", 0755)
	repo := filepath.Join(b.dir, "repo")
	env := append(b.env(true, "VISUAL="+editor, "TERM=xterm", s.tokenVar()), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null")
	for _, args := range [][]string{
		{"init", "-q", repo},
		{"-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-q"},
	} {
		cmd := exec.Command(git, args...)
		cmd.Env = env
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %q: %v\n%s", args, err, out)
		}
	}
	cmd := exec.Command(git, "-C", repo, "log", "--format=%s")
	cmd.Env = env
	if out, err := cmd.Output(); err != nil || strings.TrimSpace(string(out)) != "written by the editor" {
		t.Fatalf("log: %q (%v)", out, err)
	}
}

// wavesrv is a fake one on a Unix socket: a JSON message per line, each answered by answer once the link gave its token.
type wavesrv struct {
	sock  string
	token string

	lock sync.Mutex
	// calls: the commands it got, in their order.
	calls []string
}

func startWavesrv(t *testing.T, answer func(command string, data json.RawMessage) any) *wavesrv {
	t.Helper()
	// Short path: a Unix socket path must fit in about 100 bytes.
	dir, err := os.MkdirTemp("", "ae")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	s := &wavesrv{sock: filepath.Join(dir, "s.sock")}
	s.token = "e30." + base64.RawURLEncoding.EncodeToString([]byte(`{"sock":`+strconv.Quote(s.sock)+`,"blockid":"b1"}`)) + ".x"
	ln, err := net.Listen("unix", s.sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go s.serve(conn, answer)
		}
	}()
	return s
}

func (s *wavesrv) serve(conn net.Conn, answer func(command string, data json.RawMessage) any) {
	defer conn.Close()
	lines := bufio.NewScanner(conn)
	lines.Buffer(nil, 8<<20)
	for lines.Scan() {
		var msg struct {
			Command, ReqId, Route string
			Data                  json.RawMessage
		}
		if json.Unmarshal(lines.Bytes(), &msg) != nil {
			return
		}
		var data any = map[string]string{}
		if msg.Command != "authenticate" {
			if data = s.answered(msg.Route+" "+msg.Command, func() any { return answer(msg.Command, msg.Data) }); data == nil {
				return
			}
		}
		out, _ := json.Marshal(map[string]any{"resid": msg.ReqId, "data": data})
		conn.Write(append(out, '\n'))
	}
}

// answered runs a test's answer under the lock: what it keeps is read once got returned.
func (s *wavesrv) answered(call string, answer func() any) any {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.calls = append(s.calls, call)
	return answer()
}

func (s *wavesrv) got() []string {
	s.lock.Lock()
	defer s.lock.Unlock()
	return slices.Clone(s.calls)
}

func (s *wavesrv) tokenVar() string {
	return "WAVETERM_JWT=" + s.token
}

// AC-1, AC-2: the text goes to wavesrv once it asked for it, and the one it answers is in the file, which stays the same file.
func TestAClaimedCallGivesAndWritesTheText(t *testing.T) {
	const written = "another text\nwith [Image #2] in it, \"quotes\" <b> and é\n"
	for _, tc := range []struct {
		name   string
		answer TextAnswer
		want   string
		calls  []string
	}{
		{"read", TextAnswer{Do: DoLeave}, draft, []string{CallCommand, TextCommand}},
		{"rewrite", TextAnswer{Do: DoWrite, Text: written}, written, []string{CallCommand, TextCommand, WrittenCommand}},
		{"rewrite to nothing", TextAnswer{Do: DoWrite}, "", []string{CallCommand, TextCommand, WrittenCommand}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := makeBench(t)
			before, err := os.Stat(b.file)
			if err != nil {
				t.Fatal(err)
			}
			var call CallRequest
			var text TextRequest
			var written WrittenRequest
			s := startWavesrv(t, func(command string, data json.RawMessage) any {
				switch command {
				case CallCommand:
					json.Unmarshal(data, &call)
					if strings.Contains(string(data), "first line") {
						t.Error("the first call says the text")
					}
					return CallAnswer{Do: DoText, Id: "r1"}
				case TextCommand:
					json.Unmarshal(data, &text)
					return tc.answer
				}
				json.Unmarshal(data, &written)
				return map[string]string{}
			})
			code, out := b.run(b.env(true, "VISUAL="+b.editor("mine", 7), s.tokenVar()), b.file)
			calls := s.got()
			if code != 0 || b.started() != nil {
				t.Fatalf("exit %d, started %q, wrote %q", code, b.started(), out)
			}
			if call.Size != int64(len(draft)) || call.FileAt != before.ModTime().UnixMilli() {
				t.Errorf("call %+v", call)
			}
			if text.Id != "r1" || text.Text != draft || text.Unread {
				t.Errorf("text %+v", text)
			}
			if got := b.text(); got != tc.want {
				t.Errorf("the file holds %q, want %q", got, tc.want)
			}
			if tc.answer.Do == DoWrite && (written.Id != "r1" || !written.Ok) {
				t.Errorf("written %+v", written)
			}
			after, err := os.Stat(b.file)
			if err != nil || !os.SameFile(before, after) || after.Mode() != before.Mode() {
				t.Errorf("the file is another one: %v, %v (%v)", before.Mode(), after, err)
			}
			var want []string
			for _, c := range tc.calls {
				want = append(want, Route+" "+c)
			}
			if !slices.Equal(calls, want) {
				t.Errorf("calls %q, want %q", calls, want)
			}
			if strings.Contains(out, "line") {
				t.Errorf("the terminal shows %q", out)
			}
		})
	}
}

// Once a call is known to come from MoltenTerm's key, no editor opens for it, whatever happens next.
func TestNoEditorOpensBehindMoltenTermsKey(t *testing.T) {
	for _, tc := range []struct {
		name   string
		answer func(command string, data json.RawMessage) any
	}{
		{"a late call", func(string, json.RawMessage) any { return CallAnswer{Do: DoLeave} }},
		{"wavesrv gone after the call", func(command string, _ json.RawMessage) any {
			if command == CallCommand {
				return CallAnswer{Do: DoText, Id: "r1"}
			}
			return nil
		}},
	} {
		b := makeBench(t)
		s := startWavesrv(t, tc.answer)
		code, _ := b.run(b.env(true, "VISUAL="+b.editor("mine", 7), s.tokenVar()), b.file)
		if code != 0 || b.started() != nil || b.text() != draft {
			t.Errorf("%s: exit %d, started %q, file %q", tc.name, code, b.started(), b.text())
		}
	}
}

// AC-4, AC-8: wavesrv asks nothing, answers with an error (an older one), or is closed.
func TestTheDevelopersEditorRunsWithoutARequest(t *testing.T) {
	quiet := startWavesrv(t, func(string, json.RawMessage) any { return CallAnswer{Do: DoEditor} })
	gone := startWavesrv(t, func(string, json.RawMessage) any { return nil })
	closed := startWavesrv(t, func(string, json.RawMessage) any { return CallAnswer{Do: DoLeave} })
	if err := os.Remove(closed.sock); err != nil {
		t.Fatal(err)
	}
	for name, s := range map[string]*wavesrv{"no request": quiet, "the link ends": gone, "closed": closed} {
		b := makeBench(t)
		b.editor("bin/code", 4)
		code, out := b.run(b.env(true, "EDITOR=code", s.tokenVar()), b.file)
		want := []string{"code", "-w", b.file, "visual=unset"}
		if got := b.started(); code != 4 || !slices.Equal(got, want) {
			t.Errorf("%s: exit %d, started %q (%s), want %q", name, code, got, out, want)
		}
	}
}

// A wavesrv that takes the connection and never answers holds the developer's editor for CallWait, no longer.
func TestASilentWavesrvIsNotWaitedForForever(t *testing.T) {
	saved := CallWait
	CallWait = 50 * time.Millisecond
	t.Cleanup(func() { CallWait = saved })
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	s := startWavesrv(t, func(string, json.RawMessage) any {
		<-release
		return nil
	})
	b := makeBench(t)
	v := ask(b.file, func(name string) string {
		if name == jwtVarName {
			return s.token
		}
		return ""
	})
	if !v.editor {
		t.Fatalf("%+v, want the developer's editor", v)
	}
}

// A file that cannot be read as text is said so, and never written.
func TestAFileThatIsNoTextIsLeft(t *testing.T) {
	for name, content := range map[string]string{"bytes that are no text": "a\xff\xfeb", "too long": strings.Repeat("x", MaxTextBytes+1)} {
		b := makeBench(t)
		b.writeFile(b.file, content, 0600)
		var text TextRequest
		s := startWavesrv(t, func(command string, data json.RawMessage) any {
			if command == CallCommand {
				return CallAnswer{Do: DoText, Id: "r1"}
			}
			json.Unmarshal(data, &text)
			return TextAnswer{Do: DoWrite, Text: "lost"}
		})
		code, _ := b.run(b.env(true, "VISUAL="+b.editor("mine", 7), s.tokenVar()), b.file)
		if calls := s.got(); len(calls) != 2 || code != 0 || !text.Unread || text.Text != "" || b.text() != content || b.started() != nil {
			t.Errorf("%s: exit %d, calls %q, unread %v, started %q", name, code, calls, text.Unread, b.started())
		}
	}
}

// Ctrl+C, Ctrl+\ and Ctrl+Z typed while the helper answers do not end it: the agent would keep its old prompt, and wavesrv
// was told that it holds the new one.
func TestAKeyTypedDoesNotEndTheHelper(t *testing.T) {
	b := makeBench(t)
	signal := func() {
		pid := <-b.pid
		b.pid <- pid
		for _, sig := range []syscall.Signal{syscall.SIGINT, syscall.SIGQUIT, syscall.SIGTSTP} {
			if err := syscall.Kill(pid, sig); err != nil {
				t.Error(err)
			}
		}
	}
	s := startWavesrv(t, func(command string, _ json.RawMessage) any {
		switch command {
		case CallCommand:
			return CallAnswer{Do: DoText, Id: "r1"}
		case TextCommand:
			signal()
			return TextAnswer{Do: DoWrite, Text: "new"}
		}
		signal()
		return map[string]string{}
	})
	code, out := b.run(b.env(true, "VISUAL="+b.editor("mine", 7), s.tokenVar()), b.file)
	if code != 0 || b.text() != "new" || b.started() != nil || len(s.got()) != 3 {
		t.Errorf("exit %d (%s), file %q, started %q, calls %q", code, out, b.text(), b.started(), s.got())
	}
}

// A file that cannot be written makes the helper fail, so the agent keeps its prompt, and wavesrv is told.
func TestAFileThatCannotBeWritten(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root writes any file")
	}
	b := makeBench(t)
	if err := os.Chmod(b.file, 0400); err != nil {
		t.Fatal(err)
	}
	written := WrittenRequest{Ok: true}
	s := startWavesrv(t, func(command string, data json.RawMessage) any {
		switch command {
		case CallCommand:
			return CallAnswer{Do: DoText, Id: "r1"}
		case TextCommand:
			return TextAnswer{Do: DoWrite, Text: "new"}
		}
		written = WrittenRequest{}
		json.Unmarshal(data, &written)
		return map[string]string{}
	})
	code, _ := b.run(b.env(true, "VISUAL="+b.editor("mine", 7), s.tokenVar()), b.file)
	if calls := s.got(); len(calls) != 3 || code != 1 || written.Ok || written.Id != "r1" || b.text() != draft || b.started() != nil {
		t.Errorf("exit %d, calls %q, %+v, file %q, started %q", code, calls, written, b.text(), b.started())
	}
}
