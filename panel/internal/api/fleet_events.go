package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/ladderairport/panel/internal/store"
)

const fleetSSEPingInterval = 25 * time.Second

type fleetEvent struct {
	name string
	data []byte
}

type fleetNodeUpsertPayload struct {
	Node        store.Node `json:"node"`
	RefreshedAt int64      `json:"refreshed_at"`
}

type fleetNodeDeletePayload struct {
	ID          string `json:"id"`
	RefreshedAt int64  `json:"refreshed_at"`
}

func (s *Server) hasFleetSubscribers() bool {
	s.fleetEventsMu.Lock()
	defer s.fleetEventsMu.Unlock()
	return len(s.fleetEventSubs) > 0
}

func (s *Server) subscribeFleetEvents() (chan fleetEvent, func()) {
	ch := make(chan fleetEvent, 32)
	s.fleetEventsMu.Lock()
	if s.fleetEventSubs == nil {
		s.fleetEventSubs = make(map[chan fleetEvent]struct{})
	}
	s.fleetEventSubs[ch] = struct{}{}
	s.fleetEventsMu.Unlock()

	return ch, func() {
		s.fleetEventsMu.Lock()
		delete(s.fleetEventSubs, ch)
		s.fleetEventsMu.Unlock()
	}
}

func (s *Server) broadcastFleetEvent(name string, payload any) {
	if !s.hasFleetSubscribers() {
		return
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	ev := fleetEvent{name: name, data: raw}
	s.fleetEventsMu.Lock()
	defer s.fleetEventsMu.Unlock()
	for ch := range s.fleetEventSubs {
		select {
		case ch <- ev:
		default:
			// Slow consumer: drop oldest buffered event to stay responsive.
			select {
			case <-ch:
			default:
			}
			select {
			case ch <- ev:
			default:
			}
		}
	}
}

func (s *Server) publishNodeUpsert(nodeID string) {
	if nodeID == "" || s.Store == nil || !s.hasFleetSubscribers() {
		return
	}
	n, err := s.Store.GetNode(nodeID)
	if err != nil {
		return
	}
	if counts, err := s.Store.CountInboundsByNode(); err == nil {
		n.InboundCount = counts[n.ID]
	}
	nodes := []store.Node{*n}
	s.annotateUplinkWS(nodes)
	s.broadcastFleetEvent("node_upsert", fleetNodeUpsertPayload{
		Node:        nodes[0],
		RefreshedAt: time.Now().Unix(),
	})
}

func (s *Server) publishNodeDelete(nodeID string) {
	if nodeID == "" || !s.hasFleetSubscribers() {
		return
	}
	s.broadcastFleetEvent("node_delete", fleetNodeDeletePayload{
		ID:          nodeID,
		RefreshedAt: time.Now().Unix(),
	})
}

// handleFleetEvents streams real-time fleet updates to browsers via SSE.
// On connect it immediately emits a full "snapshot" event, followed by
// incremental "node_upsert" and "node_delete" events plus 25s heartbeats.
func (s *Server) handleFleetEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "当前响应不支持流式推送")
		return
	}

	ch, unsubscribe := s.subscribeFleetEvents()
	defer unsubscribe()

	nodes, err := s.Store.ListNodes()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	counts, err := s.Store.CountInboundsByNode()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	ov := buildOverview(nodes, counts)
	s.annotateUplinkWS(ov.Nodes)
	snap, err := json.Marshal(ov)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	if _, err := fmt.Fprintf(w, "event: snapshot\ndata: %s\n\n", snap); err != nil {
		return
	}
	flusher.Flush()

	pingTicker := time.NewTicker(fleetSSEPingInterval)
	defer pingTicker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case ev := <-ch:
			if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.name, ev.data); err != nil {
				return
			}
			flusher.Flush()
		case <-pingTicker.C:
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}
