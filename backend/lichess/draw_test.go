package lichess

import (
	"context"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"board/backend/chess"
	"board/backend/uci"
)

func drawRunner(t *testing.T, d DrawOffer, fen string) *runner {
	t.Helper()
	b := NewBot(Hooks{})
	b.cfg.Draw = d
	r := newRunner(b, "g", &GameInfo{Color: "white"})
	pos, err := chess.ParseFEN(fen)
	if err != nil {
		t.Fatal(err)
	}
	r.pos, r.play = pos, true
	return r
}

// choose is the engine choosing a move with this score.
func choose(r *runner, cp int) bool {
	r.lastLine, r.lastLinePly = uci.Info{HasScore: true, ScoreCP: cp, PV: []string{"e2e4"}}, len(r.moves)
	return r.offerDrawLocked()
}

func TestDrawOfferRules(t *testing.T) {
	const rookEnding = "8/5k2/8/8/8/8/4RK2/3r4 w - - 0 1" // 4 pieces
	// Three moves in a row within 10 centipawns.
	r := drawRunner(t, DrawOffer{Enabled: true, Score: 10, Moves: 3, Pieces: 10}, rookEnding)
	for i, tc := range []struct {
		cp   int
		want bool
	}{{0, false}, {-10, false}, {10, true}, {11, false}, {0, false}, {5, false}, {-5, true}} {
		if got := choose(r, tc.cp); got != tc.want {
			t.Errorf("move %d (score %d): offer %v, want %v", i+1, tc.cp, got, tc.want)
		}
	}
	// A mate is no draw, whatever the limit.
	r.lastLine, r.lastLinePly = uci.Info{HasScore: true, IsMate: true, Mate: 3}, 0
	if r.offerDrawLocked() {
		t.Error("offered a draw with a mate in sight")
	}

	// Too many pieces on the board.
	r = drawRunner(t, DrawOffer{Enabled: true, Score: 0, Moves: 1, Pieces: 10}, chess.StartFEN)
	if choose(r, 0) {
		t.Error("offered a draw with 32 pieces on the board")
	}
	// Turned off.
	r = drawRunner(t, DrawOffer{Score: 0, Moves: 1, Pieces: 32, EGTBZero: true}, rookEnding)
	r.tbDraw = map[int]bool{0: true}
	if choose(r, 0) {
		t.Error("offered a draw though draw offers are off")
	}
	// A move without a score does not count as a drawn one.
	r = drawRunner(t, DrawOffer{Enabled: true, Score: 0, Moves: 1, Pieces: 32}, rookEnding)
	if r.offerDrawLocked() {
		t.Error("offered a draw without a score")
	}
}

func TestNoDrawWhenAheadOnTimeWithoutIncrement(t *testing.T) {
	const rookEnding = "8/5k2/8/8/8/8/4RK2/3r4 w - - 0 1"
	d := DrawOffer{Enabled: true, Score: 0, Moves: 1, Pieces: 10, EGTBZero: true}
	for _, tc := range []struct {
		name               string
		wtime, btime, winc int64
		want               bool
	}{
		{"ahead, no increment", 60000, 30000, 0, false},
		{"behind, no increment", 30000, 60000, 0, true},
		{"level, no increment", 30000, 30000, 0, true},
		{"ahead, with increment", 60000, 30000, 2000, true},
		{"no clock", 0, 0, 0, true},
	} {
		r := drawRunner(t, d, rookEnding)
		r.state = GameState{WTime: tc.wtime, BTime: tc.btime, WInc: tc.winc, BInc: tc.winc}
		if got := choose(r, 0); got != tc.want {
			t.Errorf("%s: offer %v, want %v", tc.name, got, tc.want)
		}
		r = drawRunner(t, d, rookEnding)
		r.state = GameState{WTime: tc.wtime, BTime: tc.btime, WInc: tc.winc, BInc: tc.winc}
		r.tbDraw = map[int]bool{0: true}
		if got := choose(r, 500); got != tc.want {
			t.Errorf("%s, tablebase draw: offer %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestDrawOfferForTablebaseDraw(t *testing.T) {
	h := newHarness(t, Policy{})
	const rookEnding = "8/5k2/8/8/8/8/4RK2/3r4 w - - 0 1"
	base := h.srv.URL + "/tablebase"
	h.fake.Tablebase = "draw"
	if draw, err := TablebaseDraw(context.Background(), base, rookEnding); err != nil || !draw {
		t.Fatalf("TablebaseDraw = %v, %v", draw, err)
	}

	asked := func(d DrawOffer, fen, category string) (*runner, int) {
		h.fake.Tablebase = category
		_, before := h.fake.Draws()
		r := drawRunner(t, d, fen)
		r.b.cfg.TablebaseURL = base
		r.b.mu.Lock()
		r.lookupTablebaseLocked()
		r.lookupTablebaseLocked() // once for a position
		r.b.mu.Unlock()
		time.Sleep(150 * time.Millisecond)
		_, after := h.fake.Draws()
		r.b.mu.Lock()
		return r, after - before
	}
	on := DrawOffer{Enabled: true, Score: 0, Moves: 10, Pieces: 10, EGTBZero: true}
	// The engine thinks it is winning, the tablebase knows better.
	if r, n := asked(on, rookEnding, "draw"); n != 1 || !choose(r, 150) {
		t.Errorf("drawn by the tablebase: asked %d times, want once and a draw offer", n)
	}
	if r, n := asked(on, rookEnding, "win"); n != 1 || choose(r, 150) {
		t.Errorf("won by the tablebase: asked %d times, want once and no offer", n)
	}
	off := on
	off.EGTBZero = false
	if _, n := asked(off, rookEnding, "draw"); n != 0 {
		t.Errorf("asked the tablebase %d times with that turned off", n)
	}
	if _, n := asked(on, chess.StartFEN, "draw"); n != 0 {
		t.Errorf("asked the tablebase %d times about a position with 32 pieces", n)
	}
}

// drawGame starts a game with the scripted engine, which gives every
// position this score.
func drawGame(t *testing.T, score string, d DrawOffer) (*harness, string) {
	t.Helper()
	engine := filepath.Join(t.TempDir(), "ponderengine")
	if out, err := exec.Command("go", "build", "-o", engine, "./testdata/ponderengine").CombinedOutput(); err != nil {
		t.Fatal(string(out))
	}
	t.Setenv("PONDER_SCORE", score)
	h := newHarness(t, Policy{Casual: true, Humans: true, MaxGames: 1})
	h.cfg.Engine = EngineConfig{Name: "Scripted", Path: engine}
	h.cfg.Draw = d
	h.fake.MaxPlies = 200
	h.connect()
	if err := h.bot.SetAutoAccept(true); err != nil {
		t.Fatal(err)
	}
	h.waitListening()
	id := h.fake.Challenge("Alice", false, false, 120, 1, "black", "standard")
	h.waitFor("game start", func(s Status) bool { return len(s.Games) == 1 })
	return h, id
}

func TestEngineOffersAndAcceptsDraw(t *testing.T) {
	h, id := drawGame(t, "0", DrawOffer{Enabled: true, Score: 0, Moves: 3, Pieces: 32})
	deadline := time.Now().Add(15 * time.Second)
	for {
		if n, _ := h.fake.Draws(); n > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the engine never offered a draw")
		}
		time.Sleep(5 * time.Millisecond)
	}
	// Not before its third move.
	if moves, _, _, _ := h.fake.Game(id); len(moves) < 5 {
		t.Errorf("offered a draw after %d moves, before its third", len(moves))
	}
	// The opponent offers one: the engine's next move accepts it.
	h.fake.OfferDraw(id)
	s := h.waitFor("the draw", func(s Status) bool { _, ok := finishedGame(s); return ok })
	g, _ := finishedGame(s)
	if moves, status, _, _ := h.fake.Game(id); status != "draw" || len(moves) > 60 || g.Result != "1/2-1/2" {
		t.Errorf("the game ended %q (%s) after %d moves, want a draw by agreement", status, g.Result, len(moves))
	}
}

func TestEngineKeepsPlayingWithAScore(t *testing.T) {
	h, id := drawGame(t, "10", DrawOffer{Enabled: true, Score: 0, Moves: 3, Pieces: 32})
	h.waitFor("ten moves", func(Status) bool { moves, _, _, _ := h.fake.Game(id); return len(moves) >= 10 })
	if n, _ := h.fake.Draws(); n != 0 {
		t.Errorf("%d draw offers with a score of 10", n)
	}
	h.bot.Resign(id)
	h.waitFor("the end", func(s Status) bool { _, ok := finishedGame(s); return ok })
}

// The opponent's draw offer shows in the game's status, and can be accepted
// by hand when the engine's own rules would not.
func TestDrawOfferCanBeAnsweredByHand(t *testing.T) {
	h, id := drawGame(t, "10", DrawOffer{Enabled: false})
	h.waitFor("a few moves", func(Status) bool { moves, _, _, _ := h.fake.Game(id); return len(moves) >= 4 })
	seen := false
	deadline := time.Now().Add(15 * time.Second)
	for {
		if _, status, _, _ := h.fake.Game(id); status != "started" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the draw was never agreed")
		}
		// The engine's next move declines an offer, so offer until one is
		// still open when it is looked at.
		h.fake.OfferDraw(id)
		for _, g := range h.bot.Status().Games {
			if g.ID == id && g.DrawOffer == "theirs" {
				seen = true
				h.bot.Draw(id, true)
			}
		}
		time.Sleep(2 * time.Millisecond)
	}
	if !seen {
		t.Error("the offer never showed in the status")
	}
	if _, status, _, _ := h.fake.Game(id); status != "draw" {
		t.Errorf("the game ended %q, want a draw", status)
	}
	s := h.waitFor("the end", func(s Status) bool { _, ok := finishedGame(s); return ok })
	if g, _ := finishedGame(s); g.Result != "1/2-1/2" || g.DrawOffer != "" {
		t.Errorf("result %s, offer %q", g.Result, g.DrawOffer)
	}
}

// raceClocks plays plies moves from the given clocks, white's (the engine's)
// costing wCost and black's bCost, noting each update as onState does.
func raceClocks(r *runner, wtime, btime, wCost, bCost, inc int64, plies int) {
	st := GameState{WTime: wtime, BTime: btime, WInc: inc, BInc: inc}
	r.noteClocksLocked(st, 0)
	for p := 1; p <= plies; p++ {
		if p%2 == 1 {
			st.WTime -= wCost
		} else {
			st.BTime -= bCost
		}
		r.noteClocksLocked(st, p)
	}
	r.state = st
}

// The game it was made for: 30+0, a tablebase draw from move 91, and the
// engine paying 200 ms a move to Lichess against the opponent's 135, which
// lost on time at move 128 with the engine moving in 5 ms.
func TestDrawOfferWhenLosingOnTime(t *testing.T) {
	const rookPawn = "8/8/8/6k1/6p1/r7/8/6KR w - - 0 1"
	const bareKing = "8/8/8/6k1/8/8/6P1/6KR w - - 0 1"
	onTime := DrawOffer{OnTime: true}
	for _, tc := range []struct {
		name         string
		d            DrawOffer
		fen          string
		wtime, btime int64 // after the moves played
		inc          int64
		plies        int
		cp           int
		want         bool
	}{
		{"losing the race", onTime, rookPawn, 4000, 4500, 0, 30, 0, true},
		{"losing the race, other draw rules on", DrawOffer{Enabled: true, Score: 0, Moves: 1, Pieces: 2, OnTime: true}, rookPawn, 4000, 4500, 0, 30, 0, true},
		{"switched off", DrawOffer{}, rookPawn, 4000, 4500, 0, 30, 0, false},
		{"plenty of moves left", onTime, rookPawn, 20000, 20000, 0, 30, 0, false},
		{"they run out too", onTime, rookPawn, 4000, 3000, 0, 30, 0, false},
		{"winning on the board", onTime, rookPawn, 4000, 4500, 0, 30, 500, false},
		{"opponent cannot mate", onTime, bareKing, 4000, 4500, 0, 30, 0, false},
		{"with increment", onTime, rookPawn, 4000, 4500, 1000, 30, 0, false},
		{"too few moves to tell", onTime, rookPawn, 4000, 4500, 0, 6, 0, false},
	} {
		r := drawRunner(t, tc.d, tc.fen)
		wMoves, bMoves := int64((tc.plies+1)/2), int64(tc.plies/2)
		raceClocks(r, tc.wtime+200*wMoves, tc.btime+135*bMoves, 200, 135, tc.inc, tc.plies)
		if r.state.WTime != tc.wtime || r.state.BTime != tc.btime {
			t.Fatalf("%s: clocks %d %d", tc.name, r.state.WTime, r.state.BTime)
		}
		if got := choose(r, tc.cp); got != tc.want {
			t.Errorf("%s: offer %v, want %v", tc.name, got, tc.want)
		}
	}
}

// The paces count each side's moves once, however many updates show them.
func TestRacePaceFromUpdates(t *testing.T) {
	r := drawRunner(t, DrawOffer{OnTime: true}, chess.StartFEN)
	raceClocks(r, 30000, 30000, 250, 100, 0, 24)
	r.noteClocksLocked(r.state, 24) // the same update again
	if p, ok := r.paceLocked(0); !ok || p != 250 {
		t.Errorf("white's pace %v %v, want 250", p, ok)
	}
	if p, ok := r.paceLocked(1); !ok || p != 100 {
		t.Errorf("black's pace %v %v, want 100", p, ok)
	}
	if len(r.clocks[0]) != raceWindow+1 {
		t.Errorf("kept %d marks, want %d", len(r.clocks[0]), raceWindow+1)
	}
}
