// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentrequest

import (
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
	sweepEvery   = 24 * time.Hour
	// outcomeEvery is how often the outcome line of a request on screen is looked at again.
	outcomeEvery = time.Second
	// outcomeWatched: only the last requests of a conversation may still get their outcome line while it is read.
	outcomeWatched = 5
)

var (
	storeNameRegex = regexp.MustCompile(`^[0-9A-Za-z-]{1,64}$`)
	errNoRequest   = errors.New("no such request")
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
	swept time.Time
	// sweeps: the sweeps in the background, which a test waits for.
	sweeps sync.WaitGroup
}

// MakeStore keeps the records under dataDir, MoltenTerm's data folder.
func MakeStore(dataDir string) *Store {
	return makeStoreAt(dataDir, time.Now)
}

func makeStoreAt(dataDir string, now func() time.Time) *Store {
	return &Store{root: filepath.Join(dataDir, "molten"), now: now, books: map[string]*book{}, swept: now()}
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
	b := s.bookLocked(blockId)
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
	defer s.sweepIfDue()
	s.lock.Lock()
	defer s.lock.Unlock()
	b := s.bookLocked(blockId)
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
	s.takeOutcomeLocked(rec.OutcomeFile)
	b.Records = append(b.Records, &rec)
	s.expireLocked(blockId, b)
	b.rev = revCounter.Add(1)
	return s.saveLocked(blockId, b)
}

// takeOutcomeLocked: a request asked again for the same commit writes its outcome in the same file, so the earlier ones
// stop reading it and keep what they read: an entry never shows the outcome of another request.
func (s *Store) takeOutcomeLocked(file string) {
	if file == "" {
		return
	}
	for blockId, b := range s.books {
		changed := false
		for _, rec := range b.Records {
			if rec.OutcomeFile == file {
				rec.OutcomeFile, changed = "", true
			}
		}
		if !changed {
			continue
		}
		if err := s.saveLocked(blockId, b); err != nil {
			log.Printf("molten agent request: the records of a terminal could not be written: %v\n", err)
		}
	}
}

func (s *Store) wholePath(blockId string, id string) string {
	return filepath.Join(s.dirOf(blockId), id+".json")
}

// bookLocked is the terminal's records, read once from its file. A file that cannot be read is an empty book: its
// messages are ordinary ones.
func (s *Store) bookLocked(blockId string) *book {
	if b := s.books[blockId]; b != nil {
		return b
	}
	b := &book{}
	if data, err := readInside(s.dirOf(blockId), bookFileName, maxBookBytes, true); err == nil {
		if json.Unmarshal(data, b) != nil || b.Version != bookVersion {
			b = &book{}
		}
	}
	kept := b.Records[:0]
	for _, rec := range b.Records {
		if rec != nil && storeNameRegex.MatchString(rec.Id) {
			kept = append(kept, rec)
		}
	}
	b.Records, b.Version, b.rev = kept, bookVersion, revCounter.Add(1)
	s.books[blockId] = b
	return b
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
	return s.bookLocked(blockId).rev
}

// Match gives the messages of read that are requests, by their key, and ties each record to its message (match.go). It
// looks at the outcome lines of the last ones too.
func (s *Store) Match(read Read) map[string]Found {
	if !storeNameRegex.MatchString(read.BlockId) {
		return nil
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	b := s.bookLocked(read.BlockId)
	if len(b.Records) == 0 {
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
	b := s.bookLocked(blockId)
	s.expireLocked(blockId, b)
	for _, rec := range b.Records {
		// Only a request a message was tied to is on a screen.
		if rec.Id == id && rec.Tie != nil {
			return *rec, true
		}
	}
	return Record{}, false
}

// Whole is the whole request of an entry of blockId's conversation; false when it is no longer kept.
func (s *Store) Whole(blockId string, id string) (Kept, bool, error) {
	rec, ok := s.recordOf(blockId, id)
	if !ok {
		return Kept{}, false, errNoRequest
	}
	if rec.Gone {
		return Kept{}, false, nil
	}
	data, err := readInside(s.dirOf(blockId), id+".json", maxBookBytes, true)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return Kept{}, false, nil
		}
		return Kept{}, false, err
	}
	var kept Kept
	if err := json.Unmarshal(data, &kept); err != nil {
		return Kept{}, false, err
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

// Picture is the picture of the comment n of an entry, with its type.
func (s *Store) Picture(blockId string, id string, n int) ([]byte, string, error) {
	rec, ok := s.recordOf(blockId, id)
	if !ok || rec.Gone || rec.Brief == "" {
		return nil, "", errNoRequest
	}
	kept, ok, err := s.Whole(blockId, id)
	if err != nil || !ok {
		return nil, "", errNoRequest
	}
	for _, c := range kept.Comments {
		mime := PictureExts[filepath.Ext(c.Picture)]
		if c.N != n || mime == "" || c.Picture != PictureName(n, filepath.Ext(c.Picture)) {
			continue
		}
		data, err := readInside(filepath.Join(s.root, filepath.FromSlash(filepath.Dir(rec.Brief))), c.Picture, maxPictureBytes, true)
		return data, mime, err
	}
	return nil, "", errNoRequest
}

func (s *Store) sweepDue() bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	if s.now().Sub(s.swept) < sweepEvery {
		return false
	}
	s.swept = s.now()
	return true
}

func (s *Store) sweepIfDue() {
	if s.sweepDue() {
		s.sweepSoon()
	}
}

func (s *Store) sweepSoon() {
	s.sweeps.Add(1)
	go func() {
		defer s.sweeps.Done()
		defer func() {
			panichandler.PanicHandler("molten:agentrequest:sweep", recover())
		}()
		s.sweep()
	}()
}

// sweep drops what is past its time in every terminal's folder, the closed ones included.
func (s *Store) sweep() {
	entries, err := os.ReadDir(filepath.Join(s.root, StoreDirName))
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() && storeNameRegex.MatchString(entry.Name()) {
			s.sweepOne(entry.Name())
		}
	}
}

func (s *Store) sweepOne(blockId string) {
	s.lock.Lock()
	defer s.lock.Unlock()
	_, open := s.books[blockId]
	b := s.bookLocked(blockId)
	if !open {
		defer delete(s.books, blockId)
	}
	if !s.expireLocked(blockId, b) {
		return
	}
	if len(b.Records) == 0 {
		os.Remove(filepath.Join(s.dirOf(blockId), bookFileName))
		os.Remove(s.dirOf(blockId))
		return
	}
	if err := s.saveLocked(blockId, b); err != nil {
		log.Printf("molten agent request: the records of a terminal could not be swept: %v\n", err)
	}
}
