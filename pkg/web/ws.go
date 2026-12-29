// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package web

import (
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/gorilla/websocket"
	"github.com/wavetermdev/waveterm/pkg/authkey"
	"github.com/wavetermdev/waveterm/pkg/baseds"
	"github.com/wavetermdev/waveterm/pkg/eventbus"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/web/webcmd"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// MOLTENTERM-PATCH (#2609): 60 s instead of Wave's 15 s. A page answers the 10 s ping from its message event, which
// Chromium does not throttle in a hidden page, but a renderer that is not scheduled for a while (a busy or
// background-priority process, the machine waking) answers several pings late: such a tab keeps its socket. A dead
// peer still goes at once (its process exit closes the TCP connection) and a hung one within a minute.
const wsReadWaitTimeout = 60 * time.Second
const wsWriteWaitTimeout = 10 * time.Second
const wsPingPeriodTickTime = 10 * time.Second
const wsInitialPingTime = 1 * time.Second
const wsMaxMessageSize = 10 * 1024 * 1024

const DefaultCommandTimeout = 2 * time.Second
const WebSocketChannelSize = 128

type StableConnInfo struct {
	ConnId       string
	LinkId       baseds.LinkId
	RegisteredAt time.Time // MOLTENTERM-PATCH (#3056)
}

var GlobalLock = &sync.Mutex{}
var RouteToConnMap = map[string]*StableConnInfo{} // stableid => StableConnInfo

func RunWebSocketServer(listener net.Listener) {
	gr := mux.NewRouter()
	gr.HandleFunc("/ws", HandleWs)
	server := &http.Server{
		ReadTimeout:    HttpReadTimeout,
		WriteTimeout:   HttpWriteTimeout,
		MaxHeaderBytes: HttpMaxHeaderBytes,
		Handler:        gr,
	}
	server.SetKeepAlivesEnabled(false)
	log.Printf("[websocket] running websocket server on %s\n", listener.Addr())
	err := server.Serve(listener)
	if err != nil {
		log.Printf("[websocket] error trying to run websocket server: %v\n", err)
	}
}

var WebSocketUpgrader = websocket.Upgrader{
	ReadBufferSize:   4 * 1024,
	WriteBufferSize:  32 * 1024,
	HandshakeTimeout: 1 * time.Second,
	CheckOrigin:      func(r *http.Request) bool { return authkey.ValidateIncomingRequest(r) == nil },
}

func HandleWs(w http.ResponseWriter, r *http.Request) {
	err := HandleWsInternal(w, r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

func getMessageType(jmsg map[string]any) string {
	if str, ok := jmsg["type"].(string); ok {
		return str
	}
	return ""
}

func getStringFromMap(jmsg map[string]any, key string) string {
	if str, ok := jmsg[key].(string); ok {
		return str
	}
	return ""
}

func processWSCommand(jmsg map[string]any, outputCh chan any, rpcInputCh chan baseds.RpcInputChType) {
	var rtnErr error
	var cmdType string
	defer func() {
		panicCtx := "processWSCommand"
		if cmdType != "" {
			panicCtx = fmt.Sprintf("processWSCommand:%s", cmdType)
		}
		panicErr := panichandler.PanicHandler(panicCtx, recover())
		if panicErr != nil {
			rtnErr = panicErr
		}
		if rtnErr == nil {
			return
		}
		rtn := map[string]any{"type": "error", "error": rtnErr.Error()}
		outputCh <- rtn
	}()
	wsCommand, err := webcmd.ParseWSCommandMap(jmsg)
	if err != nil {
		rtnErr = fmt.Errorf("cannot parse wscommand: %v", err)
		return
	}
	cmdType = wsCommand.GetWSCommand()
	switch cmd := wsCommand.(type) {
	case *webcmd.WSRpcCommand:
		rpcMsg := cmd.Message
		if rpcMsg == nil {
			return
		}
		if rpcMsg.Command != "" {
			cmdType = fmt.Sprintf("%s:%s", cmdType, rpcMsg.Command)
		}
		msgBytes, err := json.Marshal(rpcMsg)
		if err != nil {
			// this really should never fail since we just unmarshalled this value
			return
		}
		rpcInputCh <- baseds.RpcInputChType{MsgBytes: msgBytes}
	}
}

// MOLTENTERM-PATCH (#2609): what ReadLoop and WriteLoop of one websocket share. `writeFailed` is set by WriteLoop
// before it closes the connection, so the read failure that follows is logged as the teardown it is.
type wsConnState struct {
	readWait    time.Duration
	writeFailed atomic.Bool
	drops       *wsDropTracker // MOLTENTERM-PATCH (#2954)
	connId      string         // MOLTENTERM-PATCH (#3056)
}

func makeWsConnState() *wsConnState {
	return &wsConnState{readWait: wsReadWaitTimeout, drops: globalWsDrops}
}

// MOLTENTERM-PATCH (#2557, #2609): a close the peer asked for (1000, 1001, or 1005 from a bare close(), which the
// frontend's WSControl and Electron main send), or a read ended by WriteLoop's own close, is an expected teardown.
func logReadEnd(routeId string, err error, st *wsConnState) {
	if websocket.IsCloseError(err, websocket.CloseNormalClosure, websocket.CloseGoingAway, websocket.CloseNoStatusReceived) {
		log.Printf("[websocket] ReadPump closed (%s): %v\n", routeId, err)
		return
	}
	if st.writeFailed.Load() {
		log.Printf("[websocket] ReadPump closed (%s) after the write side failed: %v\n", routeId, err)
		return
	}
	// MOLTENTERM-PATCH (#2954, #3056): a 1006 waits for its tab to come back before it is called an error, unless the
	// tab came back first.
	if websocket.IsCloseError(err, websocket.CloseAbnormalClosure) && st.drops != nil {
		holdOrRecoverDrop(routeId, st.connId, err, st.drops)
		return
	}
	log.Printf("[websocket] ReadPump error (%s): %v\n", routeId, err)
}

func ReadLoop(conn *websocket.Conn, outputCh chan any, closeCh chan any, rpcInputCh chan baseds.RpcInputChType, routeId string, st *wsConnState) {
	conn.SetReadLimit(wsMaxMessageSize)
	defer close(closeCh)
	for {
		// MOLTENTERM-PATCH (#2609): the deadline is set right before each read, so the time this loop spends handing
		// a message on (a blocked rpcInputCh or outputCh) never counts against the peer.
		conn.SetReadDeadline(time.Now().Add(st.readWait))
		_, message, err := conn.ReadMessage()
		if err != nil {
			logReadEnd(routeId, err, st)
			break
		}
		jmsg := map[string]any{}
		err = json.Unmarshal(message, &jmsg)
		if err != nil {
			log.Printf("[websocket] error unmarshalling json: %v\n", err)
			break
		}
		msgType := getMessageType(jmsg)
		if msgType == "pong" {
			// nothing
			continue
		}
		if msgType == "ping" {
			now := time.Now()
			pongMessage := map[string]interface{}{"type": "pong", "stime": now.UnixMilli()}
			outputCh <- pongMessage
			continue
		}
		wsCommand := getStringFromMap(jmsg, "wscommand")
		if wsCommand == "" {
			continue
		}
		processWSCommand(jmsg, outputCh, rpcInputCh)
	}
}

func WritePing(conn *websocket.Conn) error {
	now := time.Now()
	pingMessage := map[string]interface{}{"type": "ping", "stime": now.UnixMilli()}
	jsonVal, _ := json.Marshal(pingMessage)
	return writeWsText(conn, jsonVal, wsWriteWaitTimeout) // MOLTENTERM-PATCH (#223)
}

// MOLTENTERM-PATCH (#223): every write gets its own deadline. Wave set one only before a ping, as long as the ping
// period, so a data write landing after it expired and before the next ping failed at once with "i/o timeout" and
// dropped a healthy socket (busy terminals hit it every few minutes).
func writeWsText(conn *websocket.Conn, barr []byte, timeout time.Duration) error {
	_ = conn.SetWriteDeadline(time.Now().Add(timeout)) // no error
	return conn.WriteMessage(websocket.TextMessage, barr)
}

// MOLTENTERM-PATCH (#2609): marks the write side failed, then closes, so ReadLoop stops at once instead of waiting
// out its read deadline (a failed ping used to leave the connection open: no more pings, and a hidden page, whose own
// ping runs about once a minute, then timed out as "ReadPump error").
func closeAfterWriteFailure(conn *websocket.Conn, st *wsConnState) {
	st.writeFailed.Store(true)
	conn.Close()
}

func WriteLoop(conn *websocket.Conn, outputCh chan any, closeCh chan any, routeId string, st *wsConnState) {
	ticker := time.NewTicker(wsInitialPingTime)
	defer ticker.Stop()
	initialPing := true
	for {
		select {
		case msg := <-outputCh:
			var barr []byte
			var err error
			if _, ok := msg.([]byte); ok {
				barr = msg.([]byte)
			} else {
				barr, err = json.Marshal(msg)
				if err != nil {
					log.Printf("[websocket] cannot marshal websocket message: %v\n", err)
					// just loop again
					break
				}
			}
			err = writeWsText(conn, barr, wsWriteWaitTimeout) // MOLTENTERM-PATCH (#223)
			if err != nil {
				closeAfterWriteFailure(conn, st) // MOLTENTERM-PATCH (#2609)
				log.Printf("[websocket] WritePump error (%s): %v\n", routeId, err)
				return
			}

		case <-ticker.C:
			err := WritePing(conn)
			if err != nil {
				closeAfterWriteFailure(conn, st) // MOLTENTERM-PATCH (#2609)
				log.Printf("[websocket] WritePump error (%s): %v\n", routeId, err)
				return
			}
			if initialPing {
				initialPing = false
				ticker.Reset(wsPingPeriodTickTime)
			}

		case <-closeCh:
			return
		}
	}
}

func registerConn(wsConnId string, stableId string, wproxy *wshutil.WshRpcProxy) {
	GlobalLock.Lock()
	defer GlobalLock.Unlock()
	curConnInfo := RouteToConnMap[stableId]
	if curConnInfo != nil {
		log.Printf("[websocket] warning: replacing existing connection for stableid %q\n", stableId)
		if curConnInfo.LinkId != baseds.NoLinkId {
			wshutil.DefaultRouter.UnregisterLink(curConnInfo.LinkId)
		}
	}
	// MOLTENTERM-PATCH (#662): only this websocket (the windows and Electron main) carries window sources.
	linkId := wshutil.DefaultRouter.RegisterWindowRouter(wproxy)
	RouteToConnMap[stableId] = &StableConnInfo{
		ConnId:       wsConnId,
		LinkId:       linkId,
		RegisteredAt: time.Now(), // MOLTENTERM-PATCH (#3056)
	}
}

func unregisterConn(wsConnId string, stableId string) {
	GlobalLock.Lock()
	defer GlobalLock.Unlock()
	curConnInfo := RouteToConnMap[stableId]
	if curConnInfo == nil || curConnInfo.ConnId != wsConnId {
		log.Printf("[websocket] warning: trying to unregister connection %q for stableid %q but it is not the current connection (ignoring)\n", wsConnId, stableId)
		return
	}
	delete(RouteToConnMap, stableId)
	if curConnInfo.LinkId != baseds.NoLinkId {
		wshutil.DefaultRouter.UnregisterLink(curConnInfo.LinkId)
	}
}

func HandleWsInternal(w http.ResponseWriter, r *http.Request) error {
	stableId := r.URL.Query().Get("stableid")
	if stableId == "" {
		return fmt.Errorf("stableid is required")
	}
	err := authkey.ValidateIncomingRequest(r)
	if err != nil {
		w.WriteHeader(http.StatusUnauthorized)
		w.Write([]byte(fmt.Sprintf("error validating authkey: %v", err)))
		log.Printf("[websocket] error validating authkey: %v\n", err)
		return err
	}
	conn, err := WebSocketUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return fmt.Errorf("WebSocket Upgrade Failed: %v", err)
	}
	defer conn.Close()
	wsConnId := uuid.New().String()
	outputCh := make(chan any, WebSocketChannelSize)
	closeCh := make(chan any)
	log.Printf("[websocket] new connection: connid:%s stableid:%s\n", wsConnId, stableId)
	eventbus.RegisterWSChannel(wsConnId, stableId, outputCh)
	defer eventbus.UnregisterWSChannel(wsConnId)
	wproxy := wshutil.MakeRpcProxyWithSize(fmt.Sprintf("ws:%s", stableId), WebSocketChannelSize, WebSocketChannelSize)
	defer wproxy.Close() // MOLTENTERM-PATCH (#2334): a router send racing this close finds the proxy closed instead of panicking
	registerConn(wsConnId, stableId, wproxy)
	defer unregisterConn(wsConnId, stableId)
	// MOLTENTERM-PATCH (#2954, #3056): after registerConn, so an old socket's 1006 either is pending here already or
	// finds this connection in RouteToConnMap (holdOrRecoverDrop).
	globalWsDrops.connected(stableId)
	connState := makeWsConnState() // MOLTENTERM-PATCH (#2609)
	connState.connId = wsConnId    // MOLTENTERM-PATCH (#3056)
	wg := &sync.WaitGroup{}
	wg.Add(2)
	go func() {
		defer func() {
			panichandler.PanicHandler("HandleWsInternal:outputCh", recover())
		}()
		// no waitgroup add here
		// move values from rpcOutputCh to outputCh
		for msgBytes := range wproxy.ToRemoteCh {
			rpcWSMsg := map[string]any{
				"eventtype": "rpc", // TODO don't hard code this (but def is in eventbus)
				"data":      json.RawMessage(msgBytes),
			}
			outputCh <- rpcWSMsg
		}
	}()
	go func() {
		defer func() {
			panichandler.PanicHandler("HandleWsInternal:ReadLoop", recover())
		}()
		defer wg.Done()
		ReadLoop(conn, outputCh, closeCh, wproxy.FromRemoteCh, stableId, connState)
	}()
	go func() {
		defer func() {
			panichandler.PanicHandler("HandleWsInternal:WriteLoop", recover())
		}()
		defer wg.Done()
		WriteLoop(conn, outputCh, closeCh, stableId, connState)
	}()
	wg.Wait()
	close(wproxy.FromRemoteCh)
	return nil
}
