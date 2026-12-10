package lichess

import (
	"fmt"
	"os"
	"sort"
	"sync"
	"time"
)

// The latency log: where each of the engine's moves spends the clock. It is
// written only when PONDER_LATENCY_LOG names a file (the app sets it to
// lichess-latency.log in its data folder).
//
// Per move, from Ponder's side:
//
//	stream  the game update arriving, to the engine being told (go/ponderhit)
//	engine  the engine told, to its bestmove
//	send    the bestmove, to the move request going out
//	post    the move request, to Lichess's answer (one round trip)
//	total   the game update arriving, to Lichess's answer
//	charged what Lichess took off the clock for the move (from the next update)
//
// charged - total is what Ponder cannot see: the update's way from Lichess to
// Ponder, and Lichess's own handling.
var latencyLog sync.Mutex

func latencyLogPath() string { return os.Getenv("PONDER_LATENCY_LOG") }

func writeLatency(text string) {
	path := latencyLogPath()
	if path == "" {
		return
	}
	latencyLog.Lock()
	defer latencyLog.Unlock()
	if st, err := os.Stat(path); err == nil && st.Size() > 4<<20 {
		os.Rename(path, path+".old")
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprint(f, text)
}

// moveTiming is one move of the engine's on its way to Lichess.
type moveTiming struct {
	ply                       int
	hit                       bool  // the search began as a ponder hit
	clock                     int64 // our clock in the update, ms
	recv, told, best, sending time.Time
	posted                    time.Time
	move                      string
}

// latencyRow is a finished move: its timings in milliseconds.
type latencyRow struct {
	ply, clock                        int64
	stream, engine, send, post, total float64
	charged                           float64 // -1 until the next update
	hit                               bool
	move                              string
}

// gameLatency gathers one game's moves.
type gameLatency struct {
	pending *moveTiming
	rows    []latencyRow
}

func ms(d time.Duration) float64 { return float64(d.Microseconds()) / 1000 }

// started notes that the engine was told to search for the move at ply.
func (g *gameLatency) started(ply int, hit bool, clock int64, recv, told time.Time) {
	if latencyLogPath() == "" {
		return
	}
	g.pending = &moveTiming{ply: ply, hit: hit, clock: clock, recv: recv, told: told}
}

// answered takes the move being timed, if it is the one for ply.
func (g *gameLatency) answered(ply int, at time.Time) *moveTiming {
	m := g.pending
	if m == nil || m.ply != ply {
		return nil
	}
	g.pending = nil
	m.best = at
	return m
}

// posted records a move that reached Lichess, and writes its line.
func (g *gameLatency) posted(gameID string, m *moveTiming) {
	r := latencyRow{
		ply: int64(m.ply), clock: m.clock, hit: m.hit, move: m.move, charged: -1,
		stream: ms(m.told.Sub(m.recv)), engine: ms(m.best.Sub(m.told)),
		send: ms(m.sending.Sub(m.best)), post: ms(m.posted.Sub(m.sending)),
		total: ms(m.posted.Sub(m.recv)),
	}
	g.rows = append(g.rows, r)
	hit := ""
	if r.hit {
		hit = " ponderhit"
	}
	writeLatency(fmt.Sprintf("%s %s ply %d %s clock %d stream %.1f engine %.1f send %.1f post %.1f total %.1f%s\n",
		time.Now().Format(time.RFC3339Nano), gameID, r.ply, r.move, r.clock, r.stream, r.engine, r.send, r.post, r.total, hit))
}

// clock notes our clock in an update: what the last move was charged.
func (g *gameLatency) clock(clock, inc int64) {
	if n := len(g.rows); n > 0 && g.rows[n-1].charged < 0 {
		g.rows[n-1].charged = float64(g.rows[n-1].clock - clock + inc)
	}
}

// summary writes the game's medians and means.
func (g *gameLatency) summary(gameID, opponent, tc, result string) {
	if latencyLogPath() == "" || len(g.rows) == 0 {
		return
	}
	col := func(f func(latencyRow) float64) (median, mean float64, n int) {
		var v []float64
		for _, r := range g.rows {
			if x := f(r); x >= 0 {
				v = append(v, x)
			}
		}
		if len(v) == 0 {
			return 0, 0, 0
		}
		sort.Float64s(v)
		sum := 0.0
		for _, x := range v {
			sum += x
		}
		return v[len(v)/2], sum / float64(len(v)), len(v)
	}
	text := fmt.Sprintf("%s %s summary vs %s %s %s, %d moves (median/mean ms):",
		time.Now().Format(time.RFC3339Nano), gameID, opponent, tc, result, len(g.rows))
	for _, c := range []struct {
		name string
		f    func(latencyRow) float64
	}{
		{"stream", func(r latencyRow) float64 { return r.stream }},
		{"engine", func(r latencyRow) float64 { return r.engine }},
		{"send", func(r latencyRow) float64 { return r.send }},
		{"post", func(r latencyRow) float64 { return r.post }},
		{"total", func(r latencyRow) float64 { return r.total }},
		{"charged", func(r latencyRow) float64 { return r.charged }},
		{"unseen", func(r latencyRow) float64 {
			if r.charged < 0 {
				return -1
			}
			return max(r.charged-r.total, 0)
		}},
	} {
		median, mean, n := col(c.f)
		if n > 0 {
			text += fmt.Sprintf(" %s %.0f/%.0f", c.name, median, mean)
		}
	}
	writeLatency(text + "\n")
	g.rows = nil
}
