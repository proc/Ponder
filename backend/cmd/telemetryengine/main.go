// Command telemetryengine is a pretend UCI engine that speaks Esper's
// telemetry, for the tests and for trying the engine window's visualizer
// without Esper. It does not search: it invents a plausible search (depths
// that grow, effort that settles on a few root moves, a clock it spends like
// a time manager) and plays the root move it has spent most on.
//
// With its Telemetry option on it sends, as Esper does,
//
//	info string esper telemetry {JSON}
//
// every 100 ms of a search and as each iteration completes, and after 3 s
// "info depth D currmove M currmovenumber N". It supports go wtime/btime/
// winc/binc/movetime/depth/infinite/ponder, ponderhit and stop.
//
// TELEMETRY_BAD=1 makes it also send malformed telemetry lines, which a GUI
// must ignore.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"board/backend/chess"
)

var (
	outMu sync.Mutex
	out   = bufio.NewWriter(os.Stdout)
)

func say(format string, a ...any) {
	outMu.Lock()
	defer outMu.Unlock()
	fmt.Fprintf(out, format+"\n", a...)
	out.Flush()
}

type rootMove struct {
	M string  `json:"m"`
	E float64 `json:"e"`
	S *string `json:"s"`
}

type tm struct {
	Soft        float64  `json:"soft"`
	Hard        float64  `json:"hard"`
	Target      *float64 `json:"target"`
	Falling     float64  `json:"falling"`
	Reduction   float64  `json:"reduction"`
	Instability float64  `json:"instability"`
	Effort      float64  `json:"effort"`
	BMC         float64  `json:"bmc"`
}

type telemetry struct {
	V         int        `json:"v"`
	Kind      string     `json:"kind"`
	T         int64      `json:"t"`
	Nodes     int64      `json:"nodes"`
	NPS       int64      `json:"nps"`
	Depth     int        `json:"depth"`
	SelDepth  int        `json:"seldepth"`
	Hashfull  int        `json:"hashfull"`
	Threads   []int      `json:"threads"`
	Pondering bool       `json:"pondering"`
	Best      *string    `json:"best"`
	Root      []rootMove `json:"root"`
	TM        *tm        `json:"tm"`
	Future    string     `json:"future,omitempty"` // a field a GUI does not know
}

type search struct {
	stop      chan struct{}
	ponderhit chan struct{}
	done      chan struct{}
}

func main() {
	pos, _ := chess.ParseFEN(chess.StartFEN)
	on, threads, bad := false, 4, os.Getenv("TELEMETRY_BAD") == "1"
	var cur *search
	end := func() {
		if cur != nil {
			close(cur.stop)
			<-cur.done
			cur = nil
		}
	}
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for in.Scan() {
		f := strings.Fields(in.Text())
		if len(f) == 0 {
			continue
		}
		switch f[0] {
		case "uci":
			say("id name Telemetry Test Engine")
			say("id author Ponder")
			say("option name Threads type spin default 4 min 1 max 64")
			say("option name Hash type spin default 64 min 1 max 4096")
			say("option name Ponder type check default false")
			say("option name Telemetry type check default false")
			say("uciok")
		case "isready":
			say("readyok")
		case "setoption":
			name, value := optionOf(f)
			switch strings.ToLower(name) {
			case "telemetry":
				on = value == "true"
			case "threads":
				if n, err := strconv.Atoi(value); err == nil && n > 0 {
					threads = n
				}
			}
		case "ucinewgame":
			end()
		case "position":
			end()
			pos = positionOf(f)
		case "go":
			end()
			cur = &search{stop: make(chan struct{}), ponderhit: make(chan struct{}), done: make(chan struct{})}
			go run(cur, pos, goArgs(f), on, threads, bad)
		case "ponderhit":
			if cur != nil {
				select {
				case <-cur.ponderhit:
				default:
					close(cur.ponderhit)
				}
			}
		case "stop":
			end()
		case "quit":
			end()
			return
		}
	}
}

func optionOf(f []string) (name, value string) {
	var n, v []string
	into := &n
	for _, tok := range f[1:] {
		switch tok {
		case "name":
			into = &n
		case "value":
			into = &v
		default:
			*into = append(*into, tok)
		}
	}
	return strings.Join(n, " "), strings.Join(v, " ")
}

func positionOf(f []string) chess.Position {
	pos, _ := chess.ParseFEN(chess.StartFEN)
	i := 1
	if i < len(f) && f[i] == "fen" {
		j := i + 1
		for j < len(f) && f[j] != "moves" {
			j++
		}
		if p, err := chess.ParseFEN(strings.Join(f[i+1:j], " ")); err == nil {
			pos = p
		}
		i = j
	} else {
		i++
	}
	if i < len(f) && f[i] == "moves" {
		for _, s := range f[i+1:] {
			mv, err := pos.ParseUCIMove(s)
			if err != nil {
				break
			}
			pos = pos.Make(mv)
		}
	}
	return pos
}

func goArgs(f []string) map[string]int64 {
	a := map[string]int64{}
	for i := 1; i < len(f); i++ {
		switch f[i] {
		case "infinite", "ponder":
			a[f[i]] = 1
		default:
			if i+1 < len(f) {
				if n, err := strconv.ParseInt(f[i+1], 10, 64); err == nil {
					a[f[i]] = n
					i++
				}
			}
		}
	}
	return a
}

// answer is "bestmove X ponder Y", Y the first legal reply.
func answer(pos chess.Position, best chess.Move) string {
	after := pos.Make(best)
	replies := after.LegalMoves()
	if len(replies) == 0 {
		return "bestmove " + best.UCI()
	}
	sort.Slice(replies, func(i, j int) bool { return replies[i].UCI() < replies[j].UCI() })
	return "bestmove " + best.UCI() + " ponder " + replies[0].UCI()
}

// run invents a search of pos and ends it with bestmove.
func run(s *search, pos chess.Position, a map[string]int64, on bool, threads int, bad bool) {
	defer close(s.done)
	moves := pos.LegalMoves()
	if len(moves) == 0 {
		say("bestmove 0000")
		return
	}
	sort.Slice(moves, func(i, j int) bool { return moves[i].UCI() < moves[j].UCI() })
	rng := rand.New(rand.NewSource(int64(len(moves))*7919 + int64(pos.Fullmove)))
	// Effort weights: a few moves draw most of it, more so as it goes deeper.
	weight := make([]float64, len(moves))
	score := make([]int, len(moves))
	for i := range moves {
		weight[i] = math.Pow(rng.Float64(), 3) + 0.01
		score[i] = rng.Intn(120) - 60
	}
	pondering := a["ponder"] == 1
	// The clock, like a time manager: planned (soft), hard and the target.
	var clock *tm
	myTime, inc := a["wtime"], a["winc"]
	if pos.Turn == chess.Black {
		myTime, inc = a["btime"], a["binc"]
	}
	if myTime > 0 && a["movetime"] == 0 && a["infinite"] == 0 {
		soft := float64(myTime)/30 + float64(inc)*0.8
		clock = &tm{Soft: soft, Hard: math.Min(soft*3, float64(myTime)/4), Falling: 1, Reduction: 1, Instability: 1, Effort: 1}
	}
	limit := func(elapsed float64) bool {
		switch {
		case pondering || a["infinite"] == 1:
			return false
		case a["movetime"] > 0:
			return elapsed >= float64(a["movetime"])
		case clock != nil:
			t := clock.Soft
			if clock.Target != nil {
				t = *clock.Target
			}
			return elapsed >= t || elapsed >= clock.Hard
		}
		return a["depth"] == 0 && elapsed >= 1000
	}
	start := time.Now()
	depths := make([]int, threads)
	depth, nextIter, iterLen := 0, 0.0, 25.0
	best := 0
	var nodes int64
	nps := int64(900_000 * threads)
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	step := time.NewTicker(10 * time.Millisecond)
	defer step.Stop()
	lastCurr := time.Time{}

	send := func(kind string, elapsed float64) {
		if !on {
			return
		}
		sum := 0.0
		for _, w := range weight {
			sum += w
		}
		order := make([]int, len(moves))
		for i := range order {
			order[i] = i
		}
		sort.Slice(order, func(i, j int) bool { return weight[order[i]] > weight[order[j]] })
		t := telemetry{V: 1, Kind: kind, T: int64(elapsed), Nodes: nodes, NPS: nps, Depth: depth,
			SelDepth: depth + 6 + depth/3, Hashfull: min(1000, int(nodes/40_000)), Threads: append([]int(nil), depths...),
			Pondering: pondering, TM: clock, Future: "ignored"}
		if depth > 0 {
			b := moves[best].UCI()
			t.Best = &b
		}
		for k, i := range order {
			if k == 12 {
				break
			}
			rm := rootMove{M: moves[i].UCI(), E: weight[i] / sum}
			if depth > 0 && (k < 4 || i == best) {
				sc := fmt.Sprintf("cp %d", score[i])
				rm.S = &sc
			}
			t.Root = append(t.Root, rm)
		}
		js, _ := json.Marshal(t)
		say("info string esper telemetry %s", js)
		if bad {
			say("info string esper telemetry {\"v\":1,\"kind\":\"tick\",\"nodes\":\"many\"}")
			say("info string esper telemetry not json")
		}
	}

	for {
		select {
		case <-s.stop:
			say("%s", answer(pos, moves[best]))
			return
		case <-s.ponderhit:
			if pondering {
				pondering = false
			}
		case <-tick.C:
			elapsed := float64(time.Since(start).Milliseconds())
			send("tick", elapsed)
			if elapsed >= 3000 && time.Since(lastCurr) > 500*time.Millisecond {
				lastCurr = time.Now()
				n := rng.Intn(len(moves))
				say("info depth %d currmove %s currmovenumber %d", depth+1, moves[n].UCI(), n+1)
			}
		case <-step.C:
			elapsed := float64(time.Since(start).Milliseconds())
			nodes = int64(elapsed) * nps / 1000
			// Effort drifts towards the best few.
			for i := range weight {
				weight[i] *= 0.995
			}
			weight[best] += 0.02
			for i := range depths {
				if rng.Intn(30) == 0 && depths[i] < depth+2 {
					depths[i]++
				}
			}
			if elapsed < nextIter || depth >= 64 {
				break
			}
			// An iteration completes.
			depth++
			for i := range depths {
				depths[i] = max(depths[i], depth-1-rng.Intn(2))
			}
			depths[0] = depth
			iterLen *= 1.5
			nextIter = elapsed + iterLen
			for i := range score {
				score[i] += rng.Intn(21) - 10
			}
			prevBest := best
			if rng.Intn(4) == 0 {
				best = rng.Intn(min(4, len(moves)))
			}
			if clock != nil {
				if best != prevBest {
					clock.BMC++
				}
				clock.BMC *= 0.5
				clock.Falling = 0.9 + rng.Float64()*0.3
				clock.Reduction = 0.8 + rng.Float64()*0.5
				clock.Instability = 1 + clock.BMC*0.6
				clock.Effort = 0.8 + rng.Float64()*0.4
				t := math.Min(clock.Hard, clock.Soft*clock.Falling*clock.Reduction*clock.Instability*clock.Effort)
				clock.Target = &t
			}
			say("info depth %d seldepth %d score cp %d nodes %d nps %d time %d pv %s",
				depth, depth+6, score[best], nodes, nps, int64(elapsed), moves[best].UCI())
			send("iter", elapsed)
			if a["depth"] > 0 && int64(depth) >= a["depth"] && !pondering {
				say("%s", answer(pos, moves[best]))
				return
			}
		}
		if limit(float64(time.Since(start).Milliseconds())) {
			say("%s", answer(pos, moves[best]))
			return
		}
	}
}
