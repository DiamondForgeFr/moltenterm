// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/termtext"
)

// The fixtures of testdata/conversation are written by hand: invented content in the shape of Claude Code's transcripts.

func fixturePath(name string) string {
	return filepath.Join("testdata", "conversation", name)
}

// readConversation reads a transcript the way the hub does (the follower's offsets, a session that builds the
// timeline) and returns the session.
func readConversation(t *testing.T, path string) *Session {
	t.Helper()
	a := MakeClaudeAdapter([]string{"/nowhere"})
	s := newConversationSession(a, path, true, true)
	pollConversation(t, a, s, openTestFollower(t, path))
	return s
}

func openTestFollower(t *testing.T, path string) *follower {
	t.Helper()
	f, err := openFollower(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(f.close)
	return f
}

func pollConversation(t *testing.T, a Adapter, s *Session, f *follower) {
	t.Helper()
	for {
		_, more, err := f.poll(func(line []byte) { parseTranscriptLine(a, s, f, line) })
		if err != nil {
			t.Fatal(err)
		}
		if !more {
			return
		}
	}
}

func jsonString(t *testing.T, text string) string {
	t.Helper()
	out, err := json.Marshal(text)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

func allTurns(t *testing.T, s *Session) []ConvTurn {
	t.Helper()
	tl := s.Timeline()
	if tl == nil {
		t.Fatal("the session builds no timeline")
	}
	turns, _, cut := tl.Turns(0, 1<<30)
	if cut {
		t.Fatal("nothing is cut with a budget this big")
	}
	return turns
}

// shape is one line per item, for the assertions that read a conversation as a whole.
func shape(turns []ConvTurn) []string {
	var rtn []string
	for i, turn := range turns {
		for _, item := range turn.Items {
			line := fmt.Sprintf("%d %s", i+1, item.Kind)
			switch item.Kind {
			case ConvTool:
				line += " " + item.Tool.Name + " " + item.Tool.Target
				if item.Tool.Done {
					line += " done"
				}
			case ConvUnknown:
				line += fmt.Sprintf(" x%d", item.Count)
			case ConvUser:
				line += " " + strings.ReplaceAll(item.Text, "\n", "\\n")
				if len(item.Images) > 0 {
					var ns []string
					for _, image := range item.Images {
						ns = append(ns, strconv.Itoa(image.N))
					}
					line += " [images " + strings.Join(ns, ",") + "]"
				}
			default:
				line += " " + strings.ReplaceAll(item.Text, "\n", "\\n")
			}
			rtn = append(rtn, line)
		}
	}
	return rtn
}

func wantShape(t *testing.T, turns []ConvTurn, want ...string) {
	t.Helper()
	got := shape(turns)
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("conversation:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestTimelineTurns(t *testing.T) {
	s := readConversation(t, fixturePath("claude-turns.jsonl"))
	turns := allTurns(t, s)
	if len(turns) != 2 {
		t.Fatalf("turns: %d", len(turns))
	}
	wantShape(t, turns,
		"1 user Add a greeting to hello.go, then run the tests",
		"1 text I will read the file first.\\n\\nThen I will **edit** it.",
		"1 tool Read /work/demo/hello.go done",
		"1 tool Edit /work/demo/hello.go done",
		"1 tool Bash go test ./... done",
		"1 text Done. The greeting prints, and the tests pass.\\n\\n- `hello.go` changed\\n- run it with `go run hello.go`",
		"2 user Now delete notes.md\\nand tell me what is left",
		"2 tool Bash rm notes.md",
	)
	if !turns[0].Ended || turns[0].Interrupted || turns[1].Ended {
		t.Errorf("turn states: %+v %+v", turns[0], turns[1])
	}
	read, edit, run := turns[0].Items[2].Tool, turns[0].Items[3].Tool, turns[0].Items[4].Tool
	if read.Family != ConvFamilyRead || !strings.Contains(read.Result, "func main()") || read.Input != `{"file_path":"/work/demo/hello.go"}` {
		t.Errorf("read: %+v", read)
	}
	if edit.Family != ConvFamilyEdit || edit.Added != 2 || edit.Removed != 1 || edit.Path != "/work/demo/hello.go" {
		t.Errorf("edit: %+v", edit)
	}
	// The call's own record cut its strings to the companion's 300; the timeline has the whole command.
	if run.Family != ConvFamilyCommand || !strings.Contains(run.Input, `go test ./...\necho done`) {
		t.Errorf("command input: %q", run.Input)
	}
	if run.Result != "ok  \tdemo\t0.012s\ndone\n" {
		t.Errorf("a result is plain text, its escapes stripped: %q", run.Result)
	}
	if strings.Contains(turns[1].Items[0].Text, "Context for the agent") {
		t.Errorf("the CLI's markup is not the developer's message: %q", turns[1].Items[0].Text)
	}
}

// The notes of an adapter cost nothing while no conversation is open: an unknown record's label is made of the parts the
// adapter hands in only once a timeline wants it.
func TestTimelineNotesCostNothingWithoutAConversation(t *testing.T) {
	s := MakeSession()
	kind, name := strings.Repeat("s", 8), strings.Repeat("t", 12)
	allocs := testing.AllocsPerRun(100, func() {
		s.NoteUnknown(kind, name, 1)
		s.NoteClear(1)
		s.notePlan(true)
		s.NoteAgentTurn(1)
	})
	if allocs != 0 {
		t.Errorf("a session with no timeline allocates %v per record of notes", allocs)
	}
	s.keepTimeline()
	s.NoteUnknown("system", "turn_end", 1)
	if turns := allTurns(t, s); len(turns) != 1 || turns[0].Items[0].Text != "system turn_end" {
		t.Errorf("the label is its parts: %+v", turns)
	}
}

// The label of a record nothing reads is made of what the record says of itself, which the developer reads to see what the
// agent did: the terminal's escapes are gone, and the characters that hide what a text says (a right-to-left override, a
// zero-width space) show as marks, as in the target of a tool call.
func TestAnUnknownRecordsLabelRevealsWhatItHides(t *testing.T) {
	for _, tc := range []struct {
		name string
		kind string
		what string
		want string
	}{
		{"a right-to-left override", "event", "gnp.\u202etxt", "event gnp.<U+202E>txt"},
		{"a zero-width space", "event", "ba\u200bd", "event ba<U+200B>d"},
		{"an escape sequence", "event", "\x1b[31mred\x1b[0m", "event red"},
		{"plain words", "system", "turn_end", "system turn_end"},
	} {
		s := MakeSession()
		s.keepTimeline()
		s.NoteUnknown(tc.kind, tc.what, 1)
		turns := allTurns(t, s)
		if len(turns) != 1 || len(turns[0].Items) != 1 {
			t.Fatalf("%s: %+v", tc.name, turns)
		}
		if got := turns[0].Items[0].Text; got != tc.want {
			t.Errorf("%s: the label is %q, want %q", tc.name, got, tc.want)
		}
	}
}

// A timeline is only for the readers that ask: a session that does not build one pays for none (the lean sessions of the
// checkpoint and Brokk's reader), and the calls of an adapter do nothing then.
func TestTimelineOffByDefault(t *testing.T) {
	a := MakeClaudeAdapter([]string{"/nowhere"})
	for _, s := range []*Session{MakeSession(), MakeLeanSession(), newTranscriptSession(a, fixturePath("claude-turns.jsonl"), true)} {
		parseFile(t, a, s, filepath.Join("conversation", "claude-turns.jsonl"))
		if s.Timeline() != nil {
			t.Error("a session builds no timeline unless asked")
		}
	}
}

func TestTimelineKeysAreOffsets(t *testing.T) {
	path := fixturePath("claude-turns.jsonl")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	offsets := []int{0}
	for i, c := range data {
		if c == '\n' && i+1 < len(data) {
			offsets = append(offsets, i+1)
		}
	}
	turns := allTurns(t, readConversation(t, path))
	// Lines (from 0): 2 is the first user message, 5 the first text, 6 the Read call, 8 its result.
	if turns[0].Items[0].Key != fmt.Sprintf("o%d", offsets[2]) || turns[0].Items[1].Key != fmt.Sprintf("o%d", offsets[5]) || turns[0].Items[2].Key != fmt.Sprintf("o%d", offsets[6]) {
		t.Errorf("keys: %s %s %s, lines at %v", turns[0].Items[0].Key, turns[0].Items[1].Key, turns[0].Items[2].Key, offsets[:8])
	}
	if turns[0].Key != turns[0].Items[0].Key {
		t.Errorf("a turn is keyed by its message: %q", turns[0].Key)
	}
	seen := map[string]bool{}
	for _, turn := range turns {
		for _, item := range turn.Items {
			if seen[item.Key] {
				t.Errorf("key %s twice", item.Key)
			}
			seen[item.Key] = true
		}
	}
	// The same transcript read again gives the same keys: the window keeps its place across a rebuild.
	again := allTurns(t, readConversation(t, path))
	if strings.Join(shape(again), "|") != strings.Join(shape(turns), "|") || again[1].Items[1].Key != turns[1].Items[1].Key {
		t.Error("a rebuilt timeline has the same keys")
	}
}

func TestFollowerLineOffsets(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.jsonl")
	lines := []string{`{"a":1}`, `{"bb":22}`, `{"ccc":333}`, `{"d":"` + strings.Repeat("é", 40) + `"}`}
	appendFile(t, path, lines[0]+"\n"+lines[1][:4])
	f := openTestFollower(t, path)
	f.buf = make([]byte, 5)
	type got struct {
		at   int64
		line string
	}
	var seen []got
	emit := func(line []byte) { seen = append(seen, got{f.lineAt, string(line)}) }
	for {
		if _, more, _ := f.poll(emit); !more {
			break
		}
	}
	appendFile(t, path, lines[1][4:]+"\n"+lines[2]+"\n"+lines[3]+"\n")
	for {
		if _, more, _ := f.poll(emit); !more {
			break
		}
	}
	at := int64(0)
	for i, line := range lines {
		if i >= len(seen) || seen[i].at != at || seen[i].line != line {
			t.Fatalf("line %d: want %d %q, got %+v", i, at, line, seen)
		}
		at += int64(len(line)) + 1
	}
}

func TestTimelineQueued(t *testing.T) {
	turns := allTurns(t, readConversation(t, fixturePath("claude-queued.jsonl")))
	// The queued lines the CLI took are the messages they became, once; the one taken back is gone, and the one still
	// waiting stays as queued. A background agent's end is no message of the developer.
	wantShape(t, turns,
		"1 user Refactor the parser",
		"1 tool Grep func parse done",
		"1 user also keep the old name working",
		"1 text I will keep `parse` as an alias.",
		"2 user and add a test",
		"2 queued a message still waiting",
	)
}

// A queued message the CLI takes is the message that follows, whether it goes alone or with others as one record: no
// queued line is left behind for what the developer already sees as said. Nothing else removes it here (a popAll would).
func TestTimelineQueuedTakenIsTheMessage(t *testing.T) {
	s := MakeSession()
	s.keepTimeline()
	for i, text := range []string{"and add a test", "keep the old name"} {
		s.SetRecordOffset(int64(i * 100))
		s.NoteQueue("enqueue", text, int64(i+1))
	}
	s.SetRecordOffset(200)
	s.NoteUserMessage("and add a test\nkeep the old name", nil, 3, true)
	s.SetRecordOffset(300)
	s.NoteQueue("enqueue", "still waiting", 4)
	wantShape(t, allTurns(t, s),
		"1 user and add a test\\nkeep the old name",
		"1 queued still waiting",
	)
}

func TestTimelineResumedShownOnce(t *testing.T) {
	turns := allTurns(t, readConversation(t, fixturePath("claude-resumed.jsonl")))
	wantShape(t, turns,
		"1 user Write the changelog entry",
		"1 text The entry is written.",
		"2 user Now translate it to French",
		"2 text Voici l'entree en francais.",
	)
}

func TestTimelineCompact(t *testing.T) {
	turns := allTurns(t, readConversation(t, fixturePath("claude-compact.jsonl")))
	wantShape(t, turns,
		"1 user Summarise the module",
		"1 text It parses lines.",
		"2 user /compact keep the parser notes",
		"2 compact ",
		"2 unknown x1",
		"3 user Continue with the tests",
	)
}

func TestTimelineUnknown(t *testing.T) {
	s := readConversation(t, fixturePath("claude-unknown.jsonl"))
	turns := allTurns(t, s)
	// #3097: the records with no message (a future type) are the CLI's book-keeping and show nothing; the line that cannot be
	// read, a system notice with a text, and the unknown block inside the agent's message still say they are shown in the
	// terminal (point 4 of the review of #3102).
	wantShape(t, turns,
		"1 user Show me the report",
		"1 unknown x2",
		"1 text Here it is.",
		"1 unknown x1",
		"2 user Thanks",
	)
	for _, turn := range turns {
		for _, item := range turn.Items {
			if strings.Contains(item.Text, "never shown") {
				t.Errorf("an unknown record's content is never shown: %+v", item)
			}
		}
	}
	// The companion counts the same transcript as before: a record of a known type with a session id is known to it.
	if s.Unsupported() {
		t.Error("a transcript with a few unknown records is supported")
	}
}

func TestTimelineInterrupted(t *testing.T) {
	turns := allTurns(t, readConversation(t, fixturePath("claude-interrupted.jsonl")))
	wantShape(t, turns,
		"1 user Run the long benchmark",
		"1 tool Bash go test -bench . ./...",
		"2 user Use a shorter one instead",
	)
	if !turns[0].Interrupted || !turns[0].Ended || turns[1].Interrupted {
		t.Errorf("only the interrupted turn says so: %+v %+v", turns[0], turns[1])
	}
	if turns[0].Items[1].Tool.Done {
		t.Error("an interrupted call has no result")
	}
}

func TestTimelineResultCaps(t *testing.T) {
	long := strings.Repeat("0123456789", 3000) + "\x1b[31mTAIL\x1b[0m"
	huge := strings.Repeat("x", largeRecordBytes+10)
	path := filepath.Join(t.TempDir(), "s.jsonl")
	appendFile(t, path, `{"type":"user","message":{"role":"user","content":"go"},"uuid":"u1","sessionId":"s","timestamp":"2026-12-01T10:00:00.000Z"}`+"\n")
	appendFile(t, path, `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"cat long"}},{"type":"tool_use","id":"t2","name":"Bash","input":{"command":"cat huge"}}]},"uuid":"a1","sessionId":"s"}`+"\n")
	appendFile(t, path, fmt.Sprintf(`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":%s}]},"uuid":"u2","sessionId":"s"}`+"\n", jsonString(t, long)))
	appendFile(t, path, fmt.Sprintf(`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t2","content":%s}]},"uuid":"u3","sessionId":"s"}`+"\n", jsonString(t, huge)))
	turns := allTurns(t, readConversation(t, path))
	long1, big := turns[0].Items[1].Tool, turns[0].Items[2].Tool
	if !long1.ResultCut || len(long1.Result) > convResultHead+convResultTail+10 || !strings.HasPrefix(long1.Result, "0123456789") || !strings.HasSuffix(long1.Result, "TAIL") {
		t.Errorf("a long result keeps its head and its tail: %d bytes cut %v ends %q", len(long1.Result), long1.ResultCut, long1.Result[max(0, len(long1.Result)-10):])
	}
	if strings.Contains(long1.Result, "\x1b") {
		t.Error("escapes are stripped")
	}
	if !big.TooLarge || !big.Done || big.Result != "" {
		t.Errorf("a result too large to be read says so: %+v", big)
	}
}

func TestTimelineCaps(t *testing.T) {
	maxTurns, maxItems := convMaxTurns, convMaxTurnItems
	t.Cleanup(func() { convMaxTurns, convMaxTurnItems = maxTurns, maxItems })
	convMaxTurns, convMaxTurnItems = 3, 4
	path := filepath.Join(t.TempDir(), "s.jsonl")
	for i := 0; i < 8; i++ {
		appendFile(t, path, fmt.Sprintf(`{"type":"user","message":{"role":"user","content":"message %d"},"uuid":"u%d","sessionId":"s"}`+"\n", i, i))
		for j := 0; j < 6; j++ {
			appendFile(t, path, fmt.Sprintf(`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"answer %d.%d"}]},"uuid":"a%d-%d","sessionId":"s"}`+"\n", i, j, i, j))
		}
	}
	s := readConversation(t, path)
	tl := s.Timeline()
	if tl.Len() != 3 || !tl.Earlier() {
		t.Fatalf("turns held: %d, earlier %v", tl.Len(), tl.Earlier())
	}
	turns := allTurns(t, s)
	for _, turn := range turns {
		if len(turn.Items) != 4 || !turn.Cut {
			t.Errorf("a turn is bounded: %d items, cut %v", len(turn.Items), turn.Cut)
		}
	}
	if last := turns[2].Items[3]; last.Text != "answer 7.5" {
		t.Errorf("the newest stays: %q", last.Text)
	}
}

func TestTimelineMemoryCap(t *testing.T) {
	maxBytes := convMaxBytes
	t.Cleanup(func() { convMaxBytes = maxBytes })
	convMaxBytes = 6 * 1024
	path := filepath.Join(t.TempDir(), "s.jsonl")
	for i := 0; i < 20; i++ {
		appendFile(t, path, fmt.Sprintf(`{"type":"user","message":{"role":"user","content":"message %d"},"uuid":"u%d","sessionId":"s"}`+"\n", i, i))
		appendFile(t, path, fmt.Sprintf(`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":%q}]},"uuid":"a%d","sessionId":"s"}`+"\n", strings.Repeat("w", 1024), i))
	}
	tl := readConversation(t, path).Timeline()
	if tl.bytes > convMaxBytes || tl.Len() >= 20 || !tl.Earlier() {
		t.Errorf("the memory is bounded: %d bytes in %d turns", tl.bytes, tl.Len())
	}
}

func TestTimelineDelta(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	appendFile(t, path, `{"type":"user","message":{"role":"user","content":"first"},"uuid":"u1","sessionId":"s"}`+"\n")
	appendFile(t, path, `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"one"}]},"uuid":"a1","sessionId":"s"}`+"\n")
	a := MakeClaudeAdapter([]string{"/nowhere"})
	s := newConversationSession(a, path, true, true)
	f := openTestFollower(t, path)
	pollConversation(t, a, s, f)
	tl := s.Timeline()
	turns, keys, _ := tl.Turns(0, 1<<30)
	rev := tl.Rev()
	if len(turns) != 1 || len(keys) != 1 || len(turns[0].Items) != 2 {
		t.Fatalf("first look: %+v %v", turns, keys)
	}
	if again, _, _ := tl.Turns(rev, 1<<30); len(again) != 0 {
		t.Errorf("nothing changed since: %+v", again)
	}
	appendFile(t, path, `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"two"}]},"uuid":"a2","sessionId":"s"}`+"\n")
	pollConversation(t, a, s, f)
	turns, keys, _ = tl.Turns(rev, 1<<30)
	if len(turns) != 1 || len(turns[0].Items) != 1 || turns[0].Items[0].Text != "two" || len(turns[0].ItemKeys) != 3 || len(keys) != 1 {
		t.Errorf("a new item of the turn: %+v %v", turns, keys)
	}
	rev = tl.Rev()
	appendFile(t, path, `{"type":"user","message":{"role":"user","content":"second"},"uuid":"u2","sessionId":"s"}`+"\n")
	pollConversation(t, a, s, f)
	turns, keys, _ = tl.Turns(rev, 1<<30)
	if len(turns) != 2 || len(keys) != 2 || turns[0].Ended != true || len(turns[0].Items) != 0 || len(turns[1].Items) != 1 {
		t.Errorf("a new turn, and the one before it ended: %+v %v", turns, keys)
	}
	// A revision the timeline never reached (another timeline's) gives everything.
	if all, _, _ := tl.Turns(rev+1_000_000, 1<<30); len(all) != 2 || len(all[0].Items) != 3 {
		t.Errorf("a revision from the future: %+v", all)
	}
}

func TestTimelineReplyBudget(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	for i := 0; i < 6; i++ {
		appendFile(t, path, fmt.Sprintf(`{"type":"user","message":{"role":"user","content":"message %d"},"uuid":"u%d","sessionId":"s"}`+"\n", i, i))
		appendFile(t, path, fmt.Sprintf(`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":%q}]},"uuid":"a%d","sessionId":"s"}`+"\n", strings.Repeat("w", 2000), i))
	}
	tl := readConversation(t, path).Timeline()
	turns, keys, cut := tl.Turns(0, 6000)
	if !cut || len(keys) != 2 || len(turns) != 2 || turns[1].Items[0].Text != "message 5" {
		t.Errorf("an answer holds the newest turns that fit: %d turns, keys %v, cut %v", len(turns), keys, cut)
	}
	if turns, keys, cut = tl.Turns(0, 1); !cut || len(keys) != 1 || len(turns) != 1 {
		t.Errorf("the newest turn is always there: %v %v", keys, cut)
	}
}

// The answer is encoded after the locks are let go, while the transcript goes on being read: it holds copies of the
// rows, never the timeline's own, which the next result changes in place.
func TestTimelineTurnsAreCopies(t *testing.T) {
	s := MakeSession()
	s.keepTimeline()
	s.SetRecordOffset(0)
	s.NoteUserMessage("go", nil, 1, false)
	s.SetRecordOffset(10)
	s.AddToolCall("t1", "Bash", `{"command":"ls"}`, 2)
	turns, _, _ := s.Timeline().Turns(0, 1<<30)
	tool := turns[0].Items[1].Tool
	s.SetRecordOffset(20)
	s.NoteToolResult("t1", "a result", false)
	s.NoteToolInput("t1", map[string]any{"command": "ls -la"})
	if tool.Done || tool.Result != "" || tool.Input != `{"command":"ls"}` || tool.Target != "" {
		t.Errorf("an answer already given changed under its reader: %+v", tool)
	}
	if now, _, _ := s.Timeline().Turns(0, 1<<30); !now[0].Items[1].Tool.Done || now[0].Items[1].Tool.Result != "a result" {
		t.Errorf("the next answer has the result: %+v", now[0].Items[1].Tool)
	}
}

// A queued message goes only when the message that follows is made of whole queued messages, in the order they were
// typed: a message that merely holds a queued text is another message, and takes none of the lines.
func TestTimelineQueuedMatchesWholeMessages(t *testing.T) {
	queue := func(texts ...string) *Session {
		s := MakeSession()
		s.keepTimeline()
		for i, text := range texts {
			s.SetRecordOffset(int64(i * 100))
			s.NoteQueue("enqueue", text, int64(i+1))
		}
		return s
	}
	tests := []struct {
		name   string
		queued []string
		taken  string
		left   []string
	}{
		{"a message that holds a queued word", []string{"ok"}, "ok then, go on", []string{"ok"}},
		{"a queued text inside a longer word", []string{"ok"}, "okay", []string{"ok"}},
		{"the same text", []string{"ok"}, "ok", nil},
		{"the same text, spaced differently", []string{"keep  the\nname"}, "keep the name", nil},
		{"several as one record", []string{"first", "second"}, "first\nsecond", nil},
		{"the second alone", []string{"ok", "ok then"}, "ok then", []string{"ok"}},
		{"in the order they were typed", []string{"a", "b"}, "b\na", []string{"a", "b"}},
		{"one of three", []string{"a", "b", "c"}, "a\nc", []string{"b"}},
		{"whole queued messages and more", []string{"a", "b"}, "a\nb\nand more", []string{"a", "b"}},
	}
	for _, tt := range tests {
		s := queue(tt.queued...)
		s.SetRecordOffset(1000)
		s.NoteUserMessage(tt.taken, nil, 10, true)
		var left []string
		for _, turn := range allTurns(t, s) {
			for _, item := range turn.Items {
				if item.Kind == ConvQueued {
					left = append(left, item.Text)
				}
			}
		}
		if strings.Join(left, "|") != strings.Join(tt.left, "|") {
			t.Errorf("%s: queued lines left %q, want %q", tt.name, left, tt.left)
		}
	}
}

// An image-only message opens its turn: the answer to it does not join the turn before. The images are those of the
// message, numbered as its placeholders are, and the placeholders are not in its text.
func TestTimelineImagesOpenTheirTurn(t *testing.T) {
	turns := allTurns(t, readConversation(t, fixturePath("claude-images.jsonl")))
	wantShape(t, turns,
		"1 user Look at the layout",
		"1 text It looks fine.",
		"2 user  [images 1]",
		"2 text That screenshot shows the sidebar.",
		"3 user and this one [images 2,3]",
		"3 text Both are the same page.",
	)
	if !turns[0].Ended || !turns[1].Ended || turns[2].Ended {
		t.Errorf("a turn per message: %+v", turns)
	}
	// A record with no imagePasteIds (an older Claude Code) numbers its images by their order, and every image carries the
	// time of its message, which is how the reader of the transcript finds it.
	if got := turns[1].Items[0].Images; len(got) != 1 || got[0].N != 1 || got[0].At != 1796144460000 {
		t.Errorf("an older record's image: %+v", got)
	}
	if got := turns[2].Items[0].Images; len(got) != 2 || got[0].N != 2 || got[1].N != 3 || got[1].At != 1796144520000 {
		t.Errorf("the images of a message with paste ids: %+v", got)
	}
}

// #3159: the text holds no placeholder, and each image says where its own stood, counted as the window counts a text.
func TestTimelineImagesKeepTheirPlace(t *testing.T) {
	at := func(numbers ...int) (images []ConvImage) {
		for _, n := range numbers {
			images = append(images, ConvImage{N: n, At: 7})
		}
		return images
	}
	cases := []struct {
		name   string
		text   string
		images []ConvImage
		want   string
		pos    []int
	}{
		{"typed by the conversation view", "[Image #5] [Image #6] The basket says [Image #5] but not [Image #6].", at(5, 6),
			"The basket says  but not .", []int{16, 25}},
		{"pasted in the terminal", "Look at [Image #2] please", at(2), "Look at  please", []int{8}},
		{"before the text", "[Image #1] Look", at(1), "Look", []int{0}},
		{"after the text", "Look [Image #1]", at(1), "Look", []int{4}},
		{"after an emoji", "\U0001F600 [Image #1] ok", at(1), "\U0001F600  ok", []int{3}},
		{"alone", "[Image #1]", at(1), "", []int{0}},
		{"not named by the text", "Look", at(3), "Look", []int{0}},
		{"no image", "Look [Image #9]", nil, "Look", nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := MakeSession()
			s.keepTimeline()
			s.SetRecordOffset(0)
			s.NoteUserMessage(tc.text, tc.images, 7, false)
			turns, _, _ := s.Timeline().Turns(0, 8000)
			item := turns[0].Items[0]
			var pos []int
			for i, image := range item.Images {
				if image.N != tc.images[i].N || image.At != 7 {
					t.Errorf("image %d is %+v", i, image)
				}
				pos = append(pos, image.Pos)
			}
			if item.Text != tc.want || !slices.Equal(pos, tc.pos) {
				t.Errorf("got %q at %v, want %q at %v", item.Text, pos, tc.want, tc.pos)
			}
			// A request of MoltenTerm is told from its message by this text (#3166).
			if shown := termtext.Message(tc.text); item.Text != shown {
				t.Errorf("got %q, but a request is compared with %q", item.Text, shown)
			}
		})
	}
}

// A background agent that ended tells the main agent after its turn is over: what the agent does then is a turn of its
// own, whose running call is not under the turn that ended. A notice that reaches an agent at work joins its turn.
func TestTimelineAgentStartedTurn(t *testing.T) {
	turns := allTurns(t, readConversation(t, fixturePath("claude-notified.jsonl")))
	wantShape(t, turns,
		"1 user Check the build",
		"1 text I started the check in the background.",
		"1 text The check passed.",
		"2 tool Bash go test ./...",
	)
	if len(turns) != 2 {
		t.Fatalf("turns: %d", len(turns))
	}
	if !turns[0].Ended || turns[1].Ended {
		t.Errorf("the first turn ended, the one the notice started goes on: %+v %+v", turns[0], turns[1])
	}
	if turns[1].Items[0].Tool.Done {
		t.Error("the call is running")
	}
}

// The newest turn is held to the budget of the answer as the others are: its oldest items go, the newest stays.
func TestTimelineNewestTurnKeepsToTheBudget(t *testing.T) {
	s := MakeSession()
	s.keepTimeline()
	s.SetRecordOffset(0)
	s.NoteUserMessage("go", nil, 1, false)
	for i := 0; i < 30; i++ {
		s.SetRecordOffset(int64(100 + i))
		s.AddText(strings.Repeat("w", 1000)+fmt.Sprintf(" %d", i), int64(i+2))
	}
	tl := s.Timeline()
	turns, keys, cut := tl.Turns(0, 8000)
	if len(turns) != 1 || len(keys) != 1 || !cut || !turns[0].Cut {
		t.Fatalf("the turn is cut to the budget: %d turns, keys %v, cut %v", len(turns), keys, cut)
	}
	turn := turns[0]
	if len(turn.Items) >= 12 || len(turn.Items) < 5 || len(turn.ItemKeys) != len(turn.Items) || !strings.HasSuffix(turn.Items[len(turn.Items)-1].Text, " 29") {
		t.Errorf("the newest items stay, and the keys are those held: %d items, %d keys", len(turn.Items), len(turn.ItemKeys))
	}
	rev := tl.Rev()
	s.SetRecordOffset(500)
	s.AddText(strings.Repeat("v", 2500), 40)
	delta, _, _ := tl.Turns(rev, 8000)
	if len(delta) != 1 || len(delta[0].Items) != 1 || !strings.HasPrefix(delta[0].Items[0].Text, "vvv") || len(delta[0].ItemKeys) >= len(turn.ItemKeys) || delta[0].ItemKeys[0] == turn.ItemKeys[0] || delta[0].ItemKeys[len(delta[0].ItemKeys)-1] != "o500" {
		t.Errorf("a delta keeps the window to the same budget, dropping the oldest it held: %+v", delta)
	}
	if whole, _, cut := tl.Turns(0, 1<<30); cut || whole[0].Cut || len(whole[0].Items) != 32 {
		t.Errorf("with room for it all, nothing is cut: %d items", len(whole[0].Items))
	}
}

// The characters that hide what a command or a file name says are shown as marks, in what the view draws of a call.
func TestTimelineHiddenCharactersInTargets(t *testing.T) {
	s := MakeSession()
	s.keepTimeline()
	s.SetRecordOffset(0)
	s.NoteUserMessage("go\u202e", nil, 1, false)
	s.SetRecordOffset(10)
	s.AddToolCall("t1", "Bash", `{"command":"rm \u202egpj.txt"}`, 2)
	s.NoteToolInput("t1", map[string]any{"command": "cat id_rsa\u202e\u2066\n#\u200b"})
	s.SetRecordOffset(20)
	s.NoteToolResult("t1", "ok", false)
	s.AddFileEdit("src/\u200bmain.go", FileUpdated, "+x\n", 3)
	turns := allTurns(t, s)
	tool := turns[0].Items[1].Tool
	if tool.Target != "cat id_rsa<U+202E><U+2066>" || !strings.Contains(tool.Input, "<U+202E>") || strings.ContainsRune(tool.Input, '\u202e') {
		t.Errorf("the command's marks: target %q input %q", tool.Target, tool.Input)
	}
	if tool.Path != "src/<U+200B>main.go" {
		t.Errorf("the path's marks: %q", tool.Path)
	}
	if turns[0].Items[0].Text != "go\u202e" {
		t.Errorf("a message is the author's own writing: %q", turns[0].Items[0].Text)
	}
}

// Run with -race: a reader that encodes its answer outside the lock, and the transcript that adds the results meanwhile.
func TestTimelineAnswerEncodedOutsideTheLock(t *testing.T) {
	s := MakeSession()
	s.keepTimeline()
	tl := s.Timeline()
	var lock sync.Mutex
	locked := func(run func()) {
		lock.Lock()
		defer lock.Unlock()
		run()
	}
	locked(func() {
		s.SetRecordOffset(0)
		s.NoteUserMessage("run them", nil, 1, false)
	})
	for i := 0; i < 40; i++ {
		id := fmt.Sprintf("t%d", i)
		at := int64(i + 2)
		locked(func() {
			s.SetRecordOffset(int64(100 + i*10))
			s.AddToolCall(id, "Bash", `{"command":"go test"}`, at)
			s.MarkApproval(id, "Bash", "", at)
		})
		// The reader takes its answer under the lock and encodes it after, as the route does; the results that arrive
		// meanwhile are written under the lock too.
		taken := make(chan struct{})
		encoded := make(chan error, 1)
		go func() {
			var turns []ConvTurn
			var keys []string
			locked(func() { turns, keys, _ = tl.Turns(0, 1<<30) })
			close(taken)
			_, err := json.Marshal(ConversationView{Turns: turns, Keys: keys})
			encoded <- err
		}()
		<-taken
		locked(func() {
			s.NoteToolInput(id, map[string]any{"command": "go test ./..."})
			s.NoteToolResult(id, "ok", false)
			s.AddFileEdit("a.go", FileUpdated, "+x\n-y\n", at)
		})
		locked(func() { s.NoteToolTooLarge(id) })
		if err := <-encoded; err != nil {
			t.Fatal(err)
		}
	}
}
