// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package web

import (
	"bytes"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/wavetermdev/waveterm/pkg/baseds"
)

func makeTestWsConnections(t *testing.T) (*websocket.Conn, *websocket.Conn, <-chan string) {
	t.Helper()
	serverConnCh := make(chan *websocket.Conn, 1)
	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Errorf("upgrade: %v", err)
			return
		}
		serverConnCh <- conn
	}))
	t.Cleanup(srv.Close)
	client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { client.Close() })
	server := <-serverConnCh
	t.Cleanup(func() { server.Close() })
	received := make(chan string, 8)
	go func() {
		for {
			_, msg, err := client.ReadMessage()
			if err != nil {
				return
			}
			received <- string(msg)
		}
	}()
	return server, client, received
}

func makeTestWsPair(t *testing.T) (*websocket.Conn, <-chan string) {
	server, _, received := makeTestWsConnections(t)
	return server, received
}

func waitForMessage(t *testing.T, received <-chan string, want string) {
	t.Helper()
	timeout := time.After(2 * time.Second)
	for {
		select {
		case msg := <-received:
			if msg == want {
				return
			}
		case <-timeout:
			t.Fatalf("client never received %s", want)
		}
	}
}

// #223: the deadline a ping leaves behind made the next data write fail with "i/o timeout" on a healthy socket.
func TestStaleWriteDeadlineFailsAWrite(t *testing.T) {
	server, _ := makeTestWsPair(t)
	if err := writeWsText(server, []byte(`{"type":"ping"}`), 50*time.Millisecond); err != nil {
		t.Fatalf("ping write: %v", err)
	}
	time.Sleep(100 * time.Millisecond)
	err := server.WriteMessage(websocket.TextMessage, []byte(`{"data":1}`))
	if err == nil || !strings.Contains(err.Error(), "i/o timeout") {
		t.Fatalf("expected an i/o timeout from the stale deadline, got %v", err)
	}
}

func TestWriteWsTextAfterPreviousDeadlineExpired(t *testing.T) {
	server, received := makeTestWsPair(t)
	if err := writeWsText(server, []byte(`{"type":"ping"}`), 50*time.Millisecond); err != nil {
		t.Fatalf("ping write: %v", err)
	}
	time.Sleep(100 * time.Millisecond)
	if err := writeWsText(server, []byte(`{"data":1}`), wsWriteWaitTimeout); err != nil {
		t.Fatalf("write after the previous deadline expired: %v", err)
	}
	waitForMessage(t, received, `{"data":1}`)
}

func readLoopLogAfterClose(t *testing.T, closeClient func(*websocket.Conn) error) string {
	t.Helper()
	output := captureLog(t)
	runReadLoopUntilClosed(t, "tab:test", makeWsConnState(), closeClient)
	return output.String()
}

func runReadLoopUntilClosed(t *testing.T, routeId string, st *wsConnState, closeClient func(*websocket.Conn) error) {
	t.Helper()
	server, client, _ := makeTestWsConnections(t)
	done := make(chan struct{})
	go func() {
		ReadLoop(server, make(chan any, 1), make(chan any), make(chan baseds.RpcInputChType, 1), routeId, st)
		close(done)
	}()
	if err := closeClient(client); err != nil {
		t.Fatalf("close client: %v", err)
	}
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("ReadLoop did not stop after the client closed")
	}
}

func TestReadLoopLogsGoingAwayAsClose(t *testing.T) {
	logs := readLoopLogAfterClose(t, func(client *websocket.Conn) error {
		return client.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseGoingAway, ""))
	})
	if strings.Contains(logs, "ReadPump error") {
		t.Fatalf("normal close was logged as an error: %s", logs)
	}
	if !strings.Contains(logs, "ReadPump closed (tab:test): websocket: close 1001 (going away)") {
		t.Fatalf("missing expected close log: %s", logs)
	}
}

// #2954: a timer of the test, fired when the test says the grace period is over.
type fakeDropTimers struct {
	lock  sync.Mutex
	fires []func()
	done  []bool
}

func (f *fakeDropTimers) start(d time.Duration, fire func()) func() bool {
	f.lock.Lock()
	defer f.lock.Unlock()
	idx := len(f.fires)
	f.fires = append(f.fires, fire)
	f.done = append(f.done, false)
	return func() bool { return f.markDone(idx) }
}

func (f *fakeDropTimers) markDone(idx int) bool {
	f.lock.Lock()
	defer f.lock.Unlock()
	if f.done[idx] {
		return false
	}
	f.done[idx] = true
	return true
}

func (f *fakeDropTimers) takeDue() []func() {
	f.lock.Lock()
	defer f.lock.Unlock()
	var due []func()
	for i, fire := range f.fires {
		if f.done[i] {
			continue
		}
		f.done[i] = true
		due = append(due, fire)
	}
	return due
}

func (f *fakeDropTimers) endGrace() {
	for _, fire := range f.takeDue() {
		fire()
	}
}

func makeTestDropState(t *testing.T) (*wsConnState, *wsDropTracker, *fakeDropTimers) {
	t.Helper()
	timers := &fakeDropTimers{}
	drops := makeWsDropTracker(time.Hour, timers.start)
	st := makeWsConnState()
	st.drops = drops
	return st, drops, timers
}

func dropClientConnection(client *websocket.Conn) error {
	return client.NetConn().Close()
}

// #2954: a 1006 nobody comes back for is still "ReadPump error", once the grace period is over.
func TestReadLoopLogsAbnormalCloseAsError(t *testing.T) {
	output := captureLog(t)
	st, drops, timers := makeTestDropState(t)
	runReadLoopUntilClosed(t, "tab:test", st, dropClientConnection)
	if logs := output.String(); strings.Contains(logs, "ReadPump error") {
		t.Fatalf("a 1006 was called an error before its grace period ended: %s", logs)
	}
	if drops.pendingCount("tab:test") != 1 {
		t.Fatalf("the 1006 was not held for its grace period")
	}
	timers.endGrace()
	logs := output.String()
	if strings.Count(logs, "ReadPump error (tab:test): websocket: close 1006") != 1 {
		t.Fatalf("a 1006 that never reconnected lost its error log: %s", logs)
	}
	if strings.Contains(logs, "ReadPump dropped") {
		t.Fatalf("a 1006 that never reconnected was logged as recovered: %s", logs)
	}
	if drops.pendingCount("tab:test") != 0 {
		t.Fatalf("an expired drop stayed pending")
	}
}

// #2954: a tab socket ended by a network change reconnects with the same stableid within the grace period.
func TestReadLoopAbnormalCloseThatReconnectsIsARecoveredDrop(t *testing.T) {
	output := captureLog(t)
	st, drops, timers := makeTestDropState(t)
	runReadLoopUntilClosed(t, "tab:test", st, dropClientConnection)
	drops.connected("tab:test")
	timers.endGrace()
	logs := output.String()
	if strings.Contains(logs, "ReadPump error") {
		t.Fatalf("a drop that reconnected was logged as an error: %s", logs)
	}
	if strings.Count(logs, "ReadPump dropped (tab:test), reconnected in ") != 1 {
		t.Fatalf("missing the recovered-drop line: %s", logs)
	}
	if drops.pendingCount("tab:test") != 0 {
		t.Fatalf("a recovered drop stayed pending")
	}
}

// #2954: one tab with two live views (two windows): both drop, one comes back, the other's loss stays an error.
func TestTwoDropsOfOneStableIdAndOneReconnectionLogOneError(t *testing.T) {
	output := captureLog(t)
	st, drops, timers := makeTestDropState(t)
	runReadLoopUntilClosed(t, "tab:test", st, dropClientConnection)
	runReadLoopUntilClosed(t, "tab:test", st, dropClientConnection)
	drops.connected("tab:test")
	timers.endGrace()
	logs := output.String()
	if n := strings.Count(logs, "ReadPump error (tab:test)"); n != 1 {
		t.Fatalf("expected one ReadPump error, got %d: %s", n, logs)
	}
	if n := strings.Count(logs, "ReadPump dropped (tab:test)"); n != 1 {
		t.Fatalf("expected one recovered drop, got %d: %s", n, logs)
	}
}

// #2954: the drops of one tab never count for another, and a connection with no drop pending logs nothing.
func TestDropsAreCountedPerStableId(t *testing.T) {
	output := captureLog(t)
	st, drops, timers := makeTestDropState(t)
	runReadLoopUntilClosed(t, "tab:aaaa", st, dropClientConnection)
	drops.connected("tab:bbbb")
	drops.connected("tab:cccc")
	timers.endGrace()
	logs := output.String()
	if strings.Count(logs, "ReadPump error (tab:aaaa)") != 1 || strings.Contains(logs, "ReadPump dropped") {
		t.Fatalf("another tab's connection hid a lost socket: %s", logs)
	}
}

// #3056: puts a connection of stableId in RouteToConnMap, as registerConn does, and takes it out after the test.
func setTestCurrentConn(t *testing.T, stableId string, connId string, registeredAt time.Time) {
	t.Helper()
	GlobalLock.Lock()
	defer GlobalLock.Unlock()
	RouteToConnMap[stableId] = &StableConnInfo{ConnId: connId, LinkId: baseds.NoLinkId, RegisteredAt: registeredAt}
	t.Cleanup(func() { removeTestCurrentConn(stableId) })
}

func removeTestCurrentConn(stableId string) {
	GlobalLock.Lock()
	defer GlobalLock.Unlock()
	delete(RouteToConnMap, stableId)
}

// #3056: the tab's new socket is registered before the read of its old one ends with a 1006.
func TestDropAfterTheTabReconnectedFirstIsARecoveredDrop(t *testing.T) {
	output := captureLog(t)
	st, drops, timers := makeTestDropState(t)
	st.connId = "conn-old"
	drops.connected("tab:test")
	setTestCurrentConn(t, "tab:test", "conn-new", time.Now())
	runReadLoopUntilClosed(t, "tab:test", st, dropClientConnection)
	if drops.pendingCount("tab:test") != 0 {
		t.Fatalf("a 1006 was held although its tab had already reconnected")
	}
	timers.endGrace()
	logs := output.String()
	if strings.Contains(logs, "ReadPump error") {
		t.Fatalf("a drop whose tab had already reconnected was logged as an error: %s", logs)
	}
	if strings.Count(logs, "ReadPump dropped (tab:test), already reconnected: websocket: close 1006") != 1 {
		t.Fatalf("missing the already-reconnected line: %s", logs)
	}
}

// #3056: the connection in RouteToConnMap is the one that dropped, so nobody came back yet.
func TestDropOfTheCurrentConnectionIsHeld(t *testing.T) {
	output := captureLog(t)
	st, drops, timers := makeTestDropState(t)
	st.connId = "conn-old"
	setTestCurrentConn(t, "tab:test", "conn-old", time.Now())
	runReadLoopUntilClosed(t, "tab:test", st, dropClientConnection)
	if drops.pendingCount("tab:test") != 1 {
		t.Fatalf("the 1006 of the current connection was not held")
	}
	timers.endGrace()
	if logs := output.String(); strings.Count(logs, "ReadPump error (tab:test)") != 1 || strings.Contains(logs, "ReadPump dropped") {
		t.Fatalf("a drop nobody came back for was not an error: %s", logs)
	}
}

// #2954, #3056: a second live view of the tab, registered long before, does not hide this view's lost socket.
func TestDropBesideAnOlderLiveViewIsStillAnError(t *testing.T) {
	output := captureLog(t)
	st, drops, timers := makeTestDropState(t)
	st.connId = "conn-view-a"
	setTestCurrentConn(t, "tab:test", "conn-view-b", time.Now().Add(-2*drops.grace))
	runReadLoopUntilClosed(t, "tab:test", st, dropClientConnection)
	if drops.pendingCount("tab:test") != 1 {
		t.Fatalf("an older live view was taken for a reconnection")
	}
	timers.endGrace()
	if logs := output.String(); strings.Count(logs, "ReadPump error (tab:test)") != 1 || strings.Contains(logs, "ReadPump dropped") {
		t.Fatalf("an older live view hid a lost socket: %s", logs)
	}
}

// #2954: the real timer path logs the error once the grace period is over, and leaves nothing pending.
func TestDropTrackerRealTimerLogsTheErrorAfterTheGrace(t *testing.T) {
	output := captureLog(t)
	drops := makeWsDropTracker(time.Millisecond, startRealDropTimer)
	st := makeWsConnState()
	st.drops = drops
	runReadLoopUntilClosed(t, "tab:test", st, dropClientConnection)
	deadline := time.Now().Add(30 * time.Second)
	for drops.pendingCount("tab:test") != 0 {
		if time.Now().After(deadline) {
			t.Fatal("the grace timer never fired")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if logs := output.String(); strings.Count(logs, "ReadPump error (tab:test)") != 1 {
		t.Fatalf("the real grace timer did not log the error: %s", logs)
	}
}

func TestDropGracePeriodCoversAReconnection(t *testing.T) {
	if globalWsDrops.grace != wsDropGracePeriod || wsDropGracePeriod < 10*time.Second {
		t.Fatalf("grace period %v is too short for a renderer to reconnect", globalWsDrops.grace)
	}
}

// #2609: WSControl.shutdown() and Electron main close without a code, which arrives as 1005.
func TestReadLoopLogsNoStatusCloseAsClose(t *testing.T) {
	logs := readLoopLogAfterClose(t, func(client *websocket.Conn) error {
		return client.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNoStatusReceived, ""))
	})
	if strings.Contains(logs, "ReadPump error") || !strings.Contains(logs, "ReadPump closed (tab:test)") {
		t.Fatalf("a close without status was not logged as a close: %s", logs)
	}
}

func captureLog(t *testing.T) *syncBuffer {
	t.Helper()
	output := &syncBuffer{}
	previousLogOutput := log.Writer()
	log.SetOutput(output)
	t.Cleanup(func() { log.SetOutput(previousLogOutput) })
	return output
}

type syncBuffer struct {
	lock sync.Mutex
	buf  bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.lock.Lock()
	defer b.lock.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.lock.Lock()
	defer b.lock.Unlock()
	return b.buf.String()
}

func startReadLoop(t *testing.T, server *websocket.Conn, rpcInputCh chan baseds.RpcInputChType, st *wsConnState) <-chan struct{} {
	t.Helper()
	done := make(chan struct{})
	go func() {
		ReadLoop(server, make(chan any, 8), make(chan any), rpcInputCh, "tab:test", st)
		close(done)
	}()
	t.Cleanup(func() {
		server.Close()
		<-done
	})
	return done
}

func waitDone(t *testing.T, done <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatalf("%s did not stop", what)
	}
}

func waitRpcInput(t *testing.T, rpcInputCh <-chan baseds.RpcInputChType) {
	t.Helper()
	select {
	case <-rpcInputCh:
	case <-time.After(30 * time.Second):
		t.Fatal("ReadLoop never handed the message on")
	}
}

func waitUntil(cond func() bool) {
	for !cond() {
		time.Sleep(10 * time.Millisecond)
	}
}

const testRpcMessage = `{"wscommand":"rpc","message":{"command":"test"}}`

// #2609: a dead or hung peer is still closed once it stays silent for the read wait.
func TestReadLoopClosesASilentPeer(t *testing.T) {
	output := captureLog(t)
	server, _, _ := makeTestWsConnections(t)
	st := makeWsConnState()
	st.readWait = 100 * time.Millisecond
	done := startReadLoop(t, server, make(chan baseds.RpcInputChType, 1), st)
	waitDone(t, done, "ReadLoop on a silent peer")
	if logs := output.String(); !strings.Contains(logs, "ReadPump error (tab:test)") || !strings.Contains(logs, "i/o timeout") {
		t.Fatalf("a silent peer was not closed on a read timeout: %s", logs)
	}
}

// #2609: a peer answering more slowly than the ping period, but within the read wait, keeps its socket.
func TestReadLoopKeepsASlowButAlivePeer(t *testing.T) {
	server, client, _ := makeTestWsConnections(t)
	st := makeWsConnState()
	st.readWait = 2 * time.Second
	rpcInputCh := make(chan baseds.RpcInputChType, 8)
	done := startReadLoop(t, server, rpcInputCh, st)
	for i := 0; i < 3; i++ {
		last := time.Now()
		waitUntil(func() bool { return time.Since(last) >= st.readWait/2 })
		if err := client.WriteMessage(websocket.TextMessage, []byte(testRpcMessage)); err != nil {
			t.Fatalf("client write: %v", err)
		}
		waitRpcInput(t, rpcInputCh)
	}
	select {
	case <-done:
		t.Fatal("ReadLoop dropped a peer that answered within the read wait")
	default:
	}
}

// The default covers several missed pings: a renderer not scheduled for a while keeps its socket.
func TestReadWaitCoversSeveralMissedPings(t *testing.T) {
	if wsReadWaitTimeout < 5*wsPingPeriodTickTime {
		t.Fatalf("read wait %v covers fewer than 5 ping periods of %v", wsReadWaitTimeout, wsPingPeriodTickTime)
	}
}

// #2609: the time ReadLoop spends handing a message on (a blocked rpcInputCh) never counts against the peer. Wave
// set the deadline when the message arrived, so a hand-off longer than the read wait failed the next read with
// "i/o timeout" although the next message was already waiting.
func TestReadLoopHandOffDoesNotCountAgainstThePeer(t *testing.T) {
	server, client, _ := makeTestWsConnections(t)
	st := makeWsConnState()
	st.readWait = time.Second
	rpcInputCh := make(chan baseds.RpcInputChType)
	done := startReadLoop(t, server, rpcInputCh, st)
	if err := client.WriteMessage(websocket.TextMessage, []byte(testRpcMessage)); err != nil {
		t.Fatalf("client write: %v", err)
	}
	sent := time.Now()
	waitUntil(func() bool { return time.Since(sent) >= 3*st.readWait })
	if err := client.WriteMessage(websocket.TextMessage, []byte(testRpcMessage)); err != nil {
		t.Fatalf("client write: %v", err)
	}
	waitRpcInput(t, rpcInputCh)
	waitRpcInput(t, rpcInputCh)
	select {
	case <-done:
		t.Fatal("ReadLoop dropped the peer after a slow hand-off")
	default:
	}
}

// #2609: a failed ping write closes the connection at once, and the read failure that follows is a teardown, not
// "ReadPump error" after waiting out the read deadline.
func TestWriteFailureEndsReadLoopAsTeardown(t *testing.T) {
	output := captureLog(t)
	server, _, _ := makeTestWsConnections(t)
	st := makeWsConnState()
	st.readWait = 10 * time.Minute
	if err := server.NetConn().(*net.TCPConn).CloseWrite(); err != nil {
		t.Fatalf("close write: %v", err)
	}
	outputCh := make(chan any, 8)
	closeCh := make(chan any)
	readDone := make(chan struct{})
	writeDone := make(chan struct{})
	go func() {
		ReadLoop(server, outputCh, closeCh, make(chan baseds.RpcInputChType, 1), "tab:test", st)
		close(readDone)
	}()
	go func() {
		WriteLoop(server, outputCh, closeCh, "tab:test", st)
		close(writeDone)
	}()
	waitDone(t, writeDone, "WriteLoop after a failed write")
	waitDone(t, readDone, "ReadLoop after the write side failed")
	logs := output.String()
	if !strings.Contains(logs, "WritePump error (tab:test)") {
		t.Fatalf("the write failure was not logged: %s", logs)
	}
	if strings.Contains(logs, "ReadPump error") || !strings.Contains(logs, "ReadPump closed (tab:test) after the write side failed") {
		t.Fatalf("the read side of a write failure was not logged as a teardown: %s", logs)
	}
}
