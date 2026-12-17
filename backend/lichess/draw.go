package lichess

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"

	"board/backend/chess"
)

// Offering and accepting draws, as lichess-bot does: the engine's move is
// sent with a draw offer (which also accepts an offer of the opponent's)
// when the game looks drawn to it.

// DrawOffer is when the engine offers or accepts a draw.
type DrawOffer struct {
	Enabled bool `json:"enabled"`
	// The game looks drawn when the engine's score was within Score
	// centipawns of zero for its last Moves moves, with at most Pieces
	// pieces (pawns and kings too) on the board.
	Score  int `json:"score"`
	Moves  int `json:"moves"`
	Pieces int `json:"pieces"`
	// EGTBZero: also when the Lichess endgame tablebase says the position
	// is a draw (seven pieces or fewer).
	EGTBZero bool `json:"egtbZero"`
	// OnTime: offer a draw when the engine is losing the race on the clock
	// in a game without increment (see losingOnTimeLocked), whatever the
	// position. It works on its own: with Enabled off, this is the only time
	// a draw is offered.
	OnTime bool `json:"onTime"`
}

// DefaultTablebaseURL is the Lichess endgame tablebase.
const DefaultTablebaseURL = "https://tablebase.lichess.ovh"

// tablebasePieces is the most pieces the tablebase knows positions with.
const tablebasePieces = 7

// mateScore stands for a mate among centipawn scores.
const mateScore = 40000

func pieceCount(pos *chess.Position) int {
	n := 0
	for _, pc := range pos.Board {
		if pc != chess.Empty {
			n++
		}
	}
	return n
}

// TablebaseDraw asks the endgame tablebase at base whether the position is
// a draw. Nothing but the position is sent.
func TablebaseDraw(ctx context.Context, base, fen string) (bool, error) {
	if base == "" {
		base = DefaultTablebaseURL
	}
	u := strings.TrimRight(base, "/") + "/standard?fen=" + url.QueryEscape(strings.ReplaceAll(fen, " ", "_"))
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("User-Agent", "Ponder (UCI chess GUI)")
	res, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		return false, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return false, &APIError{Status: res.StatusCode, Message: "tablebase: " + res.Status}
	}
	var out struct {
		Category string `json:"category"`
	}
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return false, err
	}
	return out.Category == "draw", nil
}

// lookupTablebaseLocked asks the tablebase about the position the engine is
// to move in, when a drawn one is a reason to offer a draw. The answer is
// used if it is there by the time the engine has chosen its move.
func (r *runner) lookupTablebaseLocked() {
	d := r.b.cfg.Draw
	n := len(r.moves)
	if !d.Enabled || !d.EGTBZero || !r.play || r.pos.Turn != r.color || r.tbAsked[n] ||
		pieceCount(&r.pos) > tablebasePieces || len(r.pos.LegalMoves()) == 0 {
		return
	}
	if r.tbAsked == nil {
		r.tbAsked = map[int]bool{}
	}
	r.tbAsked[n] = true
	base, fen, ctx := r.b.cfg.TablebaseURL, r.pos.FEN(), r.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	go func() {
		draw, err := TablebaseDraw(ctx, base, fen)
		if err != nil || !draw {
			return
		}
		r.b.mu.Lock()
		if r.tbDraw == nil {
			r.tbDraw = map[int]bool{}
		}
		r.tbDraw[n] = true
		r.b.mu.Unlock()
	}()
}

// aheadOnTimeLocked reports whether the game has a clock with no increment
// and the engine has more time left than its opponent: then it plays on
// for the win on time rather than offer or accept a draw. The engine's
// clock has been running since the last state while it thought.
func (r *runner) aheadOnTimeLocked() bool {
	st := r.state
	if st.WTime <= 0 && st.BTime <= 0 {
		return false // no clock (correspondence, unlimited)
	}
	if st.WInc > 0 || st.BInc > 0 {
		return false
	}
	mine, theirs := st.WTime, st.BTime
	if r.color == chess.Black {
		mine, theirs = theirs, mine
	}
	if len(r.moves) >= 2 && !r.stateAt.IsZero() {
		mine -= time.Since(r.stateAt).Milliseconds()
	}
	return mine > theirs
}

// offerDrawLocked notes the engine's score for the move it has just chosen
// and reports whether the move goes with a draw offer.
func (r *runner) offerDrawLocked() bool {
	n := len(r.moves)
	if r.lastLinePly == n && r.lastLine.HasScore {
		score := r.lastLine.ScoreCP
		if r.lastLine.IsMate {
			score = mateScore
			if r.lastLine.Mate < 0 {
				score = -mateScore
			}
		}
		r.scores = append(r.scores, score)
	}
	d := r.b.cfg.Draw
	if d.OnTime && r.losingOnTimeLocked() {
		return true
	}
	if !d.Enabled || r.aheadOnTimeLocked() {
		return false
	}
	if d.EGTBZero && r.tbDraw[n] {
		return true
	}
	moves := d.Moves
	if moves < 1 {
		moves = 1
	}
	if len(r.scores) < moves || pieceCount(&r.pos) > d.Pieces {
		return false
	}
	for _, s := range r.scores[len(r.scores)-moves:] {
		if s > d.Score || s < -d.Score {
			return false
		}
	}
	return true
}

// The clock race. Without increment every move costs some clock that nothing
// gives back: the thinking, and the way to Lichess and back, which from far
// away can be 200 ms a move against an opponent's 130. In a long game that
// goes nowhere (a drawn ending shuffled to and fro) the side whose clock
// covers fewer moves at its own pace loses on time, however fast its engine
// plays: a 30 s game was lost so at move 128, in a tablebase draw, with the
// engine moving in 5 ms. Losing that race, a draw is worth offering.
const (
	// The paces are each side's clock cost per move over its last
	// raceWindow moves, known once it has made raceMinMoves of them.
	raceWindow   = 12
	raceMinMoves = 6
	// The race is lost when the engine's clock covers fewer than
	// raceMovesLeft more moves at its pace, and the opponent's covers at
	// least raceMargin more than that at theirs.
	raceMovesLeft = 30
	raceMargin    = 5
	// Winning by more than this (centipawns, the engine's own score) the
	// game may well be won on the board before the clock runs out.
	raceWinning = 300
)

// clockMark is a side's clock in an update, and how many moves it had made.
type clockMark struct {
	moves int
	ms    int64
}

// noteClocksLocked keeps the clocks of an update, for the paces. Only games
// with a clock and no increment are raced.
func (r *runner) noteClocksLocked(st GameState, plies int) {
	if st.WInc > 0 || st.BInc > 0 || (st.WTime <= 0 && st.BTime <= 0) {
		return
	}
	for side, ms := range [2]int64{st.WTime, st.BTime} {
		made := (plies + 1 - side) / 2 // white's moves, then black's
		marks := r.clocks[side]
		if k := len(marks); k > 0 && marks[k-1].moves >= made {
			continue // no move of this side's since
		}
		marks = append(marks, clockMark{made, ms})
		if len(marks) > raceWindow+1 {
			marks = marks[len(marks)-raceWindow-1:]
		}
		r.clocks[side] = marks
	}
}

// paceLocked is what a move has cost side's clock lately, in ms, and false
// while it has made too few moves to tell.
func (r *runner) paceLocked(side int) (float64, bool) {
	marks := r.clocks[side]
	if len(marks) < 2 {
		return 0, false
	}
	first, last := marks[0], marks[len(marks)-1]
	n := last.moves - first.moves
	if n < raceMinMoves {
		return 0, false
	}
	return max(float64(first.ms-last.ms)/float64(n), 1), true
}

// losingOnTimeLocked reports whether, in a game without increment, the
// engine is losing the race on the clock: few moves left at its pace, and
// clearly more at the opponent's. Not when the opponent cannot mate (running
// out of time is then a draw anyway), nor when the engine is winning well.
func (r *runner) losingOnTimeLocked() bool {
	st := r.state
	if st.WInc > 0 || st.BInc > 0 || (st.WTime <= 0 && st.BTime <= 0) {
		return false
	}
	us, them := 0, 1
	mine, theirs := st.WTime, st.BTime
	if r.color == chess.Black {
		us, them = 1, 0
		mine, theirs = theirs, mine
	}
	theirColor := chess.Black
	if r.color == chess.Black {
		theirColor = chess.White
	}
	if !r.pos.CanMate(theirColor) {
		return false
	}
	if k := len(r.scores); k > 0 && r.scores[k-1] > raceWinning {
		return false
	}
	ourPace, ok1 := r.paceLocked(us)
	theirPace, ok2 := r.paceLocked(them)
	if !ok1 || !ok2 {
		return false
	}
	// The engine's clock has been running since the update while it thought.
	if !r.stateAt.IsZero() {
		mine -= time.Since(r.stateAt).Milliseconds()
	}
	ourLeft := float64(max(mine, 0)) / ourPace
	theirLeft := float64(theirs) / theirPace
	return ourLeft < raceMovesLeft && theirLeft >= ourLeft+raceMargin
}
