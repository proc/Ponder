package lichess

import (
	"context"
	"errors"
	"net"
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

func TestNetLatencyPingsWhileLive(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			c.Close()
		}
	}()

	n := newNetLatency()
	n.Configure(true, 60, "http://"+ln.Addr().String())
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
	n.dial = func(context.Context, string, string) (net.Conn, error) {
		dialed <- struct{}{}
		return nil, errors.New("no")
	}
	n.Configure(false, 1, "")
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
