package lichess

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

func TestHostPort(t *testing.T) {
	for in, want := range map[string]string{
		"":                      "lichess.org:443",
		"https://lichess.org":   "lichess.org:443",
		"https://lichess.dev/":  "lichess.dev:443",
		"http://localhost:9663": "localhost:9663",
		"http://127.0.0.1":      "127.0.0.1:80",
		"::not a url::":         "lichess.org:443",
	} {
		if got := hostPort(in); got != want {
			t.Errorf("hostPort(%q) = %q, want %q", in, got, want)
		}
	}
}

type latencyEvents struct {
	mu    sync.Mutex
	views []NetLatencyView
	got   chan struct{}
}

func (e *latencyEvents) emit(name string, data any) {
	if name != "netLatency" {
		return
	}
	e.mu.Lock()
	e.views = append(e.views, data.(NetLatencyView))
	e.mu.Unlock()
	select {
	case e.got <- struct{}{}:
	default:
	}
}

func (e *latencyEvents) wait(t *testing.T, n int) NetLatencyView {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		e.mu.Lock()
		if len(e.views) >= n {
			v := e.views[len(e.views)-1]
			e.mu.Unlock()
			return v
		}
		e.mu.Unlock()
		select {
		case <-e.got:
		case <-deadline:
			t.Fatalf("waited for %d readings", n)
		}
	}
}

func TestProbeURL(t *testing.T) {
	for in, want := range map[string]string{
		"":                      "https://lichess.org/api/account",
		"https://lichess.org/":  "https://lichess.org/api/account",
		"http://localhost:9663": "http://localhost:9663/api/account",
		"::not a url::":         "https://lichess.org/api/account",
	} {
		if got := probeURL(in); got != want {
			t.Errorf("probeURL(%q) = %q, want %q", in, got, want)
		}
	}
}

// The ping is the server's answer time on an open connection, any status.
func TestRoundTripTimesTheAnswer(t *testing.T) {
	var paths []string
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.URL.Path)
		mu.Unlock()
		time.Sleep(40 * time.Millisecond)
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()
	client := &http.Client{}
	for i := 0; i < 2; i++ {
		rtt := roundTrip(context.Background(), client, probeURL(srv.URL))
		if rtt < 40 || rtt > 1000 {
			t.Fatalf("round trip %.1f ms, want the server's 40 ms", rtt)
		}
	}
	if len(paths) != 2 || paths[0] != netProbePath {
		t.Fatalf("requests %v", paths)
	}
	srv.Close()
	if rtt := roundTrip(context.Background(), client, probeURL(srv.URL)); rtt != -1 {
		t.Fatalf("no server: %.1f, want -1", rtt)
	}
}

func TestNetLatencyPingsWhileLive(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()
	n := newNetLatency()
	n.Configure(true, 60, srv.URL)
	var mu sync.Mutex
	game, live := "abc", true
	active := func() (string, bool) { mu.Lock(); defer mu.Unlock(); return game, live }
	ev := &latencyEvents{got: make(chan struct{}, 8)}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go n.Run(ctx, ev.emit, active)

	v := ev.wait(t, 1)
	if v.Game != "abc" || v.Ping < 0 || len(v.Samples) != 1 || v.Move != -1 || v.Loss != 0 {
		t.Fatalf("first reading %+v", v)
	}

	// A move sent in the game shows at once, with the pings so far.
	n.noteMove("abc", 120*time.Millisecond)
	v = ev.wait(t, 2)
	if v.Move != 120 || v.Moves != 1 || v.MoveAvg != 120 || len(v.Samples) != 1 {
		t.Fatalf("after a move %+v", v)
	}
	// A move in another game is kept for it, not shown.
	n.noteMove("other", time.Second)

	// The game ends: one empty reading, then nothing.
	mu.Lock()
	live = false
	mu.Unlock()
	n.Wake()
	v = ev.wait(t, 3)
	if v.Game != "" {
		t.Fatalf("after the game %+v", v)
	}
}

func TestNetLatencyOffMeasuresNothing(t *testing.T) {
	n := newNetLatency()
	dialed := make(chan struct{}, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		select {
		case dialed <- struct{}{}:
		default:
		}
	}))
	defer srv.Close()
	n.Configure(false, 1, srv.URL)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go n.Run(ctx, func(string, any) {}, func() (string, bool) { return "g", true })
	select {
	case <-dialed:
		t.Fatal("pinged while off")
	case <-time.After(1500 * time.Millisecond):
	}
}

func TestNetLatencyView(t *testing.T) {
	n := newNetLatency()
	n.game = "g"
	n.pings = []float64{40, -1, 60, 50}
	n.moves["g"] = []float64{100, 200}
	v := n.viewLocked()
	if v.Ping != 50 || v.Avg != 50 || v.Loss != 25 || v.Jitter != 15 || v.Move != 200 || v.MoveAvg != 150 || v.Moves != 2 {
		t.Fatalf("view %+v", v)
	}
}
