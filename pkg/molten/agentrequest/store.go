// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentrequest

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/util/fileutil"
)

// Where the records are kept, and for how long (FR-CONV-007, AC-6). A terminal has one folder,
// <data>/molten/agentrequests/<terminal>/:
//
//   - requests.json holds the short form of each request (its kind, its sender, when, its marks, the message it is tied
//     to), which is all the entry needs;
//   - <id>.json holds the whole one (the comments, the context, the line as it was typed).
//
// The whole one goes with the request's files, after Retention: its file is deleted, and with it the line and the paths,
// of which only a sum and a length stay, so that the message is still known. The short form stays ShortRetention, so that
// a conversation of last month still reads as it did, and its detail says the request is no longer kept. The folder is
// apart from the request's own, which the agent is asked to write its outcome line in.
//
// The sweep, at the start and every sweepEvery, is what makes these times true for the terminals and the requests nobody
// looks at any more, the folders of the requests with their pictures included (SweepFolders).

const (
	StoreDirName = "agentrequests"
	// Retention: how long a request's files and its whole form are kept.
	Retention = 30 * 24 * time.Hour
	// ShortRetention: how long the short form is.
	ShortRetention = 365 * 24 * time.Hour

	bookFileName = "requests.json"
	bookVersion  = 1
	// maxRecords is how many requests a terminal keeps, the oldest going first.
	maxRecords   = 500
	maxBookBytes = 8 * 1024 * 1024
	sweepEvery   = time.Hour
	// outcomeEvery is how often the outcome line of a request on screen is looked at again.
	outcomeEvery = time.Second
	// outcomeWatched: only the last requests of a conversation may still get their outcome line while it is read.
	outcomeWatched = 5
)

var (
	storeNameRegex = regexp.MustCompile(`^[0-9A-Za-z-]{1,64}$`)
	// wholeFileRegex is the names the store gives a whole request, and what a write cut short leaves of its files.
	wholeFileRegex = regexp.MustCompile(`^(?:[0-9a-f]{16}\.json(?:\.tmp)?|requests\.json\.tmp)$`)
	errNoRequest   = errors.New("no such request")
	errLaterBook   = errors.New("written by a later version of MoltenTerm")
	revCounter     atomic.Int64
)

// Record is a request MoltenTerm typed in a terminal, and what ties it to its message.
type Record struct {
	Id string `json:"id"`
	Request
	// To: the first name of the agent it was typed for.
	To string `json:"to,omitempty"`
	// Agent, Session, Offset, Run, At, Submitted and Opening are what the matching rule reads (match.go). Offset: -1 when
	// the transcript was not known.
	Agent     string `json:"agent"`
	Session   string `json:"session,omitempty"`
	Offset    int64  `json:"offset"`
	Run       int64  `json:"run,omitempty"`
	At        int64  `json:"at"`
	Submitted bool   `json:"submitted,omitempty"`
	Opening   bool   `json:"opening,omitempty"`
	LineLen   int    `json:"linelen"`
	LineSum   string `json:"linesum"`
	Tie       *Tie   `json:"tie,omitempty"`
	// Brief and OutcomeFile: relative to <data>/molten; BriefSum: the brief as MoltenTerm wrote it.
	Brief       string `json:"brief,omitempty"`
	BriefSum    string `json:"briefsum,omitempty"`
	OutcomeFile string `json:"outcomefile,omitempty"`
	// Outcome: the last one read, which outlives its file.
	Outcome *Outcome `json:"outcome,omitempty"`
	// Gone: the whole request is no longer kept.
	Gone bool `json:"gone,omitempty"`

	// Line is kept in the whole form only.
	Line string `json:"-"`

	outcomeAt time.Time
}

// Kept is the whole request, on disk and as the unfolded entry gets it.
type Kept struct {
	Detail
	// Line: the text typed in the agent's prompt, as it was; "" for a private one.
	Line string `json:"line,omitempty"`
	// Brief: the brief it points to, when it is still the one MoltenTerm wrote.
	Brief string `json:"brief,omitempty"`
}

type book struct {
	Version int       `json:"version"`
	Records []*Record `json:"records"`

	rev int64
}

// Store keeps the records. Its lock is held during its small file writes, one when a line is typed and one when a record
// is tied to its message.
type Store struct {
	root string
	now  func() time.Time

	lock  sync.Mutex
	books map[string]*book
}

// MakeStore keeps the records under dataDir, MoltenTerm's data folder.
func MakeStore(dataDir string) *Store {
	return makeStoreAt(dataDir, time.Now)
}

func makeStoreAt(dataDir string, now func() time.Time) *Store {
	return &Store{root: filepath.Join(dataDir, "molten"), now: now, books: map[string]*book{}}
}

// Forget drops what is held in memory of a closed terminal. Its files stay: the terminal may come back.
func (s *Store) Forget(blockId string) {
	s.lock.Lock()
	defer s.lock.Unlock()
	delete(s.books, blockId)
}

// Reported takes the session the agent of blockId says it writes (its own hook, or the transcript its process holds
// open). It settles the session of the first prompt of an agent MoltenTerm just started, which is not known when the
// terminal opens (rule 2 of match.go): the first one reported after it.
func (s *Store) Reported(blockId string, agent string, session string) {
	if !storeNameRegex.MatchString(blockId) || agent == "" || session == "" {
		return
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	b, err := s.bookLocked(blockId)
	if err != nil {
		return
	}
	changed := false
	for _, rec := range b.Records {
		age := s.now().Sub(time.UnixMilli(rec.At))
		if rec.Opening && rec.Session == "" && rec.Agent == agent && age <= openingWindow {
			rec.Session, changed = session, true
		}
	}
	if !changed {
		return
	}
	b.rev = revCounter.Add(1)
	if err := s.saveLocked(blockId, b); err != nil {
		log.Printf("molten agent request: the records of a terminal could not be written: %v\n", err)
	}
}

func (s *Store) dirOf(blockId string) string {
	return filepath.Join(s.root, StoreDirName, blockId)
}

// inside is a path of MoltenTerm's data folder as a record keeps it, "" for any other path.
func (s *Store) inside(path string) string {
	if path == "" {
		return ""
	}
	rel, err := filepath.Rel(s.root, path)
	if err != nil || !filepath.IsLocal(rel) {
		return ""
	}
	return filepath.ToSlash(rel)
}

func randomId() string {
	var buf [8]byte
	rand.Read(buf[:])
	return hex.EncodeToString(buf[:])
}

// Add keeps a record of blockId. Its request is cleaned and bounded, and its paths are kept only inside the data folder.
func (s *Store) Add(blockId string, rec Record) error {
	if !storeNameRegex.MatchString(blockId) {
		return errNoRequest
	}
	rec.Request = rec.Request.cleaned()
	rec.To = oneLine(rec.To, maxLabel)
	rec.Id, rec.Tie, rec.Outcome, rec.Gone = randomId(), nil, nil, false
	rec.Brief, rec.OutcomeFile = s.inside(rec.BriefPath), s.inside(rec.OutcomePath)
	rec.BriefPath, rec.OutcomePath = "", ""
	kept := Kept{Line: rec.Line}
	if rec.Private {
		kept.Line = ""
	}
	if rec.Whole != nil {
		kept.Detail = *rec.Whole
	}
	rec.Whole = nil
	if rec.Brief != "" {
		if data, err := readInside(s.root, rec.Brief, maxBriefBytes, true); err == nil {
			rec.BriefSum = textSum(string(data))
		}
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	// First, whatever becomes of the record: the line was typed, so the file is this request's from now on.
	s.takeOutcomeLocked(rec.OutcomeFile)
	b, err := s.bookLocked(blockId)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.dirOf(blockId), 0700); err != nil {
		return err
	}
	data, err := json.Marshal(kept)
	if err != nil {
		return err
	}
	if err := fileutil.AtomicWriteFile(s.wholePath(blockId, rec.Id), data, 0600); err != nil {
		return err
	}
	b.Records = append(b.Records, &rec)
	s.expireLocked(blockId, b)
	b.rev = revCounter.Add(1)
	return s.saveLocked(blockId, b)
}

// terminals are the ones that have a folder, the closed ones included.
func (s *Store) terminals() []string {
	entries, err := os.ReadDir(filepath.Join(s.root, StoreDirName))
	if err != nil {
		return nil
	}
	var rtn []string
	for _, entry := range entries {
		if entry.IsDir() && storeNameRegex.MatchString(entry.Name()) {
			rtn = append(rtn, entry.Name())
		}
	}
	return rtn
}

// takeOutcomeLocked: a request asked again for the same commit writes its outcome in the same file, so the earlier ones
// stop reading it and keep what they read: an entry never shows the outcome of another request. The earlier one may be in
// a terminal nobody opened since the app started, so every terminal's file is looked at.
func (s *Store) takeOutcomeLocked(file string) {
	if file == "" {
		return
	}
	named, err := json.Marshal(file)
	if err != nil {
		return
	}
	for _, blockId := range s.terminals() {
		if err := s.takeOutcomeOfLocked(blockId, file, named); err != nil {
			log.Printf("molten agent request: the outcome of an earlier request could not be let go of: %v\n", err)
		}
	}
}

func (s *Store) takeOutcomeOfLocked(blockId string, file string, named []byte) error {
	if s.books[blockId] == nil {
		// Nearly every file names no such outcome: those are read and not parsed.
		if data, err := readInside(s.dirOf(blockId), bookFileName, maxBookBytes, true); err == nil && !bytes.Contains(data, named) {
			return nil
		}
		defer delete(s.books, blockId)
	}
	b, err := s.bookLocked(blockId)
	if err != nil {
		return err
	}
	changed := false
	for _, rec := range b.Records {
		if rec.OutcomeFile == file {
			rec.OutcomeFile, changed = "", true
		}
	}
	if !changed {
		return nil
	}
	return s.saveLocked(blockId, b)
}

func (s *Store) wholePath(blockId string, id string) string {
	return filepath.Join(s.dirOf(blockId), id+".json")
}

// bookLocked is the terminal's records, read once from its file. A missing file, and one that holds no book, are an empty
// one. Any other error says nothing of what the file holds (no file handle left, no permission, a later version's), so
// there is no book at all: the messages are ordinary ones until it reads again, and nothing is written over it.
func (s *Store) bookLocked(blockId string) (*book, error) {
	if b := s.books[blockId]; b != nil {
		return b, nil
	}
	b := &book{}
	data, err := readInside(s.dirOf(blockId), bookFileName, maxBookBytes, true)
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		return nil, err
	case json.Unmarshal(data, b) != nil || b.Version < bookVersion:
		b = &book{}
	case b.Version > bookVersion:
		return nil, errLaterBook
	}
	kept := b.Records[:0]
	for _, rec := range b.Records {
		if rec != nil && storeNameRegex.MatchString(rec.Id) {
			kept = append(kept, rec)
		}
	}
	b.Records, b.Version, b.rev = kept, bookVersion, revCounter.Add(1)
	s.books[blockId] = b
	return b, nil
}

func (s *Store) saveLocked(blockId string, b *book) error {
	data, err := json.Marshal(b)
	for err == nil && len(data) > maxBookBytes && len(b.Records) > 1 {
		half := len(b.Records) / 2
		for _, rec := range b.Records[:half] {
			os.Remove(s.wholePath(blockId, rec.Id))
		}
		b.Records = b.Records[half:]
		data, err = json.Marshal(b)
	}
	if err != nil {
		return err
	}
	return fileutil.AtomicWriteFile(filepath.Join(s.dirOf(blockId), bookFileName), data, 0600)
}

// expireLocked drops what is past its time: the whole form after Retention, the short one after ShortRetention and past
// the terminal's cap. It tells whether something went.
func (s *Store) expireLocked(blockId string, b *book) bool {
	now := s.now()
	changed := false
	kept := b.Records[:0]
	for i, rec := range b.Records {
		age := now.Sub(time.UnixMilli(rec.At))
		if age >= ShortRetention || len(b.Records)-i > maxRecords {
			os.Remove(s.wholePath(blockId, rec.Id))
			changed = true
			continue
		}
		if age >= Retention && !rec.Gone {
			s.lookAtOutcomeLocked(rec)
			rec.Gone, rec.Brief, rec.BriefSum, rec.OutcomeFile = true, "", "", ""
			os.Remove(s.wholePath(blockId, rec.Id))
			changed = true
		}
		kept = append(kept, rec)
	}
	b.Records = kept
	if changed {
		b.rev = revCounter.Add(1)
	}
	return changed
}

// lookAtOutcomeLocked reads the outcome line of a request again; true when it changed. A file that went away leaves the
// last one read.
func (s *Store) lookAtOutcomeLocked(rec *Record) bool {
	rec.outcomeAt = s.now()
	if rec.OutcomeFile == "" {
		return false
	}
	out := readOutcome(s.root, rec.OutcomeFile)
	if out == nil || (rec.Outcome != nil && *out == *rec.Outcome) {
		return false
	}
	rec.Outcome = out
	return true
}

// Rev changes with the records of a terminal.
func (s *Store) Rev(blockId string) int64 {
	if !storeNameRegex.MatchString(blockId) {
		return 0
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	b, err := s.bookLocked(blockId)
	if err != nil {
		return 0
	}
	return b.rev
}

// Match gives the messages of read that are requests, by their key, and ties each record to its message (match.go). It
// looks at the outcome lines of the last ones too.
func (s *Store) Match(read Read) map[string]Found {
	if !storeNameRegex.MatchString(read.BlockId) {
		return nil
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	b, err := s.bookLocked(read.BlockId)
	if err != nil || len(b.Records) == 0 {
		return nil
	}
	changed := s.expireLocked(read.BlockId, b)
	found := matchMessages(b.Records, read)
	rtn := map[string]Found{}
	watched := 0
	for i := len(read.Messages) - 1; i >= 0; i-- {
		recs := found[i]
		if len(recs) == 0 {
			continue
		}
		msg := read.Messages[i]
		_, rest := madeOf(msg, recs)
		f := Found{Rest: rest}
		for _, rec := range recs {
			if rec.Tie == nil {
				rec.Tie, rec.Session = &Tie{Key: msg.Key, At: msg.At}, read.Session
				changed = true
			}
			if rec.outcomeAt.IsZero() || (watched < outcomeWatched && s.now().Sub(rec.outcomeAt) >= outcomeEvery) {
				changed = s.lookAtOutcomeLocked(rec) || changed
			}
			watched++
			f.Records = append(f.Records, *rec)
		}
		rtn[msg.Key] = f
	}
	if changed {
		if err := s.saveLocked(read.BlockId, b); err != nil {
			log.Printf("molten agent request: the records of a terminal could not be written: %v\n", err)
		}
	}
	return rtn
}

func (s *Store) recordOf(blockId string, id string) (Record, bool) {
	if !storeNameRegex.MatchString(blockId) || !storeNameRegex.MatchString(id) {
		return Record{}, false
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	b, err := s.bookLocked(blockId)
	if err != nil {
		return Record{}, false
	}
	s.expireLocked(blockId, b)
	for _, rec := range b.Records {
		// Only a request a message was tied to is on a screen.
		if rec.Id == id && rec.Tie != nil {
			return *rec, true
		}
	}
	return Record{}, false
}

// keptOf reads the whole form of a request; false when it is no longer kept.
func (s *Store) keptOf(blockId string, rec Record) (Kept, bool, error) {
	if rec.Gone {
		return Kept{}, false, nil
	}
	data, err := readInside(s.dirOf(blockId), rec.Id+".json", maxBookBytes, true)
	if errors.Is(err, fs.ErrNotExist) {
		return Kept{}, false, nil
	}
	if err != nil {
		return Kept{}, false, err
	}
	var kept Kept
	if err := json.Unmarshal(data, &kept); err != nil {
		return Kept{}, false, err
	}
	return kept, true, nil
}

// Whole is the whole request of an entry of blockId's conversation; false when it is no longer kept.
func (s *Store) Whole(blockId string, id string) (Kept, bool, error) {
	rec, ok := s.recordOf(blockId, id)
	if !ok {
		return Kept{}, false, errNoRequest
	}
	kept, ok, err := s.keptOf(blockId, rec)
	if err != nil || !ok {
		return Kept{}, false, err
	}
	for i := range kept.Comments {
		kept.Comments[i].PictureSum = ""
	}
	kept.Line = plainText([]byte(kept.Line))
	if rec.Brief != "" && rec.BriefSum != "" {
		// The brief is in a folder the agent writes in: what is no longer MoltenTerm's own text is not shown as it.
		if data, err := readInside(s.root, rec.Brief, maxBriefBytes, true); err == nil && textSum(string(data)) == rec.BriefSum {
			kept.Brief = plainText(data)
		}
	}
	return kept, true, nil
}

// Picture is the picture of the comment n of an entry, with its type. It is in a folder the agent writes in, like the
// brief: one that is no longer the picture MoltenTerm wrote there is not shown under the developer's comment.
func (s *Store) Picture(blockId string, id string, n int) ([]byte, string, error) {
	rec, ok := s.recordOf(blockId, id)
	if !ok || rec.Brief == "" {
		return nil, "", errNoRequest
	}
	kept, ok, err := s.keptOf(blockId, rec)
	if err != nil || !ok {
		return nil, "", errNoRequest
	}
	for _, c := range kept.Comments {
		mime := PictureExts[filepath.Ext(c.Picture)]
		if c.N != n || mime == "" || c.Picture != PictureName(n, filepath.Ext(c.Picture)) {
			continue
		}
		data, err := readInside(filepath.Join(s.root, filepath.FromSlash(filepath.Dir(rec.Brief))), c.Picture, maxPictureBytes, true)
		if err != nil || textSum(string(data)) != c.PictureSum {
			return nil, "", errNoRequest
		}
		return data, mime, nil
	}
	return nil, "", errNoRequest
}

// sweepOn sweeps at once, then at each tick, until ticks is closed. Each sweep recovers by itself, so that one that fails
// does not stop the next ones.
func (s *Store) sweepOn(ticks <-chan time.Time) {
	defer func() {
		panichandler.PanicHandler("molten:agentrequest:sweeps", recover())
	}()
	for {
		s.sweep()
		if _, more := <-ticks; !more {
			return
		}
	}
}

// sweep drops what is past its time in every terminal's folder, the closed ones included, then the folders of the
// requests: a terminal's records read their outcome line one last time when their request goes.
func (s *Store) sweep() {
	defer func() {
		panichandler.PanicHandler("molten:agentrequest:sweep", recover())
	}()
	for _, blockId := range s.terminals() {
		s.sweepOne(blockId)
	}
	SweepFolders(filepath.Join(s.root, FoldersDirName), s.now())
}

func (s *Store) sweepOne(blockId string) {
	s.lock.Lock()
	defer s.lock.Unlock()
	if _, open := s.books[blockId]; !open {
		defer delete(s.books, blockId)
	}
	b, err := s.bookLocked(blockId)
	if err != nil {
		b = &book{}
	}
	changed := s.expireLocked(blockId, b)
	s.sweepStraysLocked(blockId, b)
	if len(b.Records) > 0 {
		if !changed {
			return
		}
		if err := s.saveLocked(blockId, b); err != nil {
			log.Printf("molten agent request: the records of a terminal could not be swept: %v\n", err)
		}
		return
	}
	// A book nobody can read is kept as long as it could hold a short form that is still due.
	path := filepath.Join(s.dirOf(blockId), bookFileName)
	if changed || s.untouchedFor(path, ShortRetention) {
		os.Remove(path)
	}
	// It goes once nothing is left in it.
	os.Remove(s.dirOf(blockId))
}

// sweepStraysLocked removes the whole requests past Retention that no record of the terminal names: their book was lost,
// cannot be read, or was not written when the app stopped. A file is written with its record, so its date says its age.
func (s *Store) sweepStraysLocked(blockId string, b *book) {
	named := map[string]bool{}
	for _, rec := range b.Records {
		named[rec.Id+".json"] = !rec.Gone
	}
	entries, err := os.ReadDir(s.dirOf(blockId))
	if err != nil {
		return
	}
	for _, entry := range entries {
		path := filepath.Join(s.dirOf(blockId), entry.Name())
		if wholeFileRegex.MatchString(entry.Name()) && !named[entry.Name()] && s.untouchedFor(path, Retention) {
			os.Remove(path)
		}
	}
}

func (s *Store) untouchedFor(path string, age time.Duration) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular() && s.now().Sub(info.ModTime()) >= age
}
