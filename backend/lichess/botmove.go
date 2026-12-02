package lichess

import (
	"path/filepath"

	"board/backend/chess"
	"board/backend/game"
	"board/backend/openings"
	"board/backend/uci"
)

// BotMove is the "lichessBotMove" event: the engine has played its move in
// one of its games, and this is what it made of the position. The app uses
// it for the engine's chat remarks (the AI writes them, in character), so
// it is sent for every game the engine plays, whether it is on the board or
// not, and only once the move has gone to Lichess: nothing here waits on it.
type BotMove struct {
	GameID         string `json:"gameId"`
	URL            string `json:"url"`
	Me             string `json:"me"`     // the bot's account
	Engine         string `json:"engine"` // the engine's own name
	Opponent       string `json:"opponent"`
	OpponentRating int    `json:"opponentRating,omitempty"`
	OpponentTitle  string `json:"opponentTitle,omitempty"`
	Side           string `json:"side"` // the engine's: white or black
	Rated          bool   `json:"rated"`
	Speed          string `json:"speed,omitempty"`
	// Ply: the moves played before the engine's; FEN: the position it moved
	// in; Moves: those moves in SAN; Last: the opponent's move that led to
	// it ("" when the engine moved first).
	Ply   int      `json:"ply"`
	FEN   string   `json:"fen"`
	Moves []string `json:"moves"`
	Last  string   `json:"last"`
	Move  string   `json:"move"` // the engine's move, SAN
	// The engine's evaluation, from White's side, and the line it expects
	// (SAN, its own move first).
	HasEval bool     `json:"hasEval"`
	CP      int      `json:"cp"`
	IsMate  bool     `json:"isMate"`
	Mate    int      `json:"mate"`
	Depth   int      `json:"depth,omitempty"`
	PV      []string `json:"pv,omitempty"`
	// What the search took: the deepest line (SelDepth), the nodes searched
	// for this move, their speed (nodes a second) and the time, when the
	// engine says.
	SelDepth int   `json:"seldepth,omitempty"`
	Nodes    int64 `json:"nodes,omitempty"`
	NPS      int64 `json:"nps,omitempty"`
	TimeMs   int64 `json:"timeMs,omitempty"`
	// WDL: the engine's win/draw/loss chances in thousandths, White's first,
	// when it reports them (UCI_ShowWDL); none when it does not.
	WDL *[3]int `json:"wdl,omitempty"`

	// The game around the move, for the engine's chat to react to:
	// EnginePath: the engine's file (its settings in the app go by it).
	// Opening: the book opening reached so far ("" when none); InBook: the
	// position the engine moved in is still a book position.
	// MyMs, OppMs: the clocks when the engine moved (0 when untimed), and
	// InitialMs the time each side started with.
	// DrawOffered: its opponent is offering a draw. Repeated: how many
	// times the position the engine moved in has stood on the board.
	EnginePath  string `json:"enginePath,omitempty"`
	Opening     string `json:"opening,omitempty"`
	InBook      bool   `json:"inBook,omitempty"`
	MyMs        int64  `json:"myMs,omitempty"`
	OppMs       int64  `json:"oppMs,omitempty"`
	InitialMs   int64  `json:"initialMs,omitempty"`
	DrawOffered bool   `json:"drawOffered,omitempty"`
	Repeated    int    `json:"repeated,omitempty"`
}

// mergeStats keeps the figures of a search as they grow: the depths, the
// nodes and the time only go up within one search (same), whatever order
// the engine's lines come in; the speed is the latest.
func mergeStats(old, in uci.Info, same bool) uci.Info {
	if !same {
		return in
	}
	in.Depth = max(in.Depth, old.Depth)
	in.SelDepth = max(in.SelDepth, old.SelDepth)
	in.Nodes = max(in.Nodes, old.Nodes)
	in.TimeMs = max(in.TimeMs, old.TimeMs)
	if in.NPS == 0 {
		in.NPS = old.NPS
	}
	return in
}

// botMoveLocked describes the engine's move (UCI) in the position it is to
// play in now. ok is false if the move cannot be read.
func (r *runner) botMoveLocked(move string, chosen game.EngineInfo) (BotMove, bool) {
	best, err := parseMove(&r.pos, move)
	if err != nil {
		return BotMove{}, false
	}
	opp := r.opponent()
	out := BotMove{
		GameID: r.id, URL: r.url(), Me: r.b.meLocked(), Engine: r.engineNameLocked(),
		Opponent: opp.DisplayName(), OpponentRating: opp.Rating, OpponentTitle: opp.Title,
		Side: r.side(), Rated: r.rated, Speed: r.speed,
		Ply: len(r.moves), FEN: r.pos.FEN(), Move: r.pos.SAN(best),
		HasEval: chosen.HasEval, CP: chosen.CP, IsMate: chosen.IsMate, Mate: chosen.Mate, Depth: chosen.Depth,
		PV: append([]string(nil), chosen.PV...), WDL: chosen.WDL,
		SelDepth: chosen.SelDepth, Nodes: chosen.Nodes, NPS: chosen.NPS, TimeMs: chosen.TimeMs,
	}
	// The search's own latest counts, which go on after its last line.
	if st := r.searchStats; r.searchStatsPly == len(r.moves) {
		out.Depth = max(out.Depth, st.Depth)
		out.SelDepth = max(out.SelDepth, st.SelDepth)
		out.Nodes = max(out.Nodes, st.Nodes)
		out.TimeMs = max(out.TimeMs, st.TimeMs)
		if st.NPS > 0 {
			out.NPS = st.NPS
		}
	}
	pos := r.start
	out.Moves = make([]string, 0, len(r.moves))
	seen := map[chess.Key]int{pos.Key(): 1}
	for _, u := range r.moves {
		mv, err := parseMove(&pos, u)
		if err != nil {
			break
		}
		out.Moves = append(out.Moves, pos.SAN(mv))
		pos = pos.Make(mv)
		seen[pos.Key()]++
		if o, ok := openings.Lookup(&pos); ok && o.Name != "" {
			out.Opening = o.String()
		}
	}
	out.Repeated = seen[r.pos.Key()]
	_, out.InBook = openings.Lookup(&r.pos)
	out.EnginePath = r.engPath
	out.InitialMs = r.initial * 1000
	if r.initial > 0 || r.increment > 0 {
		out.MyMs, out.OppMs = r.state.WTime, r.state.BTime
		if r.color == chess.Black {
			out.MyMs, out.OppMs = out.OppMs, out.MyMs
		}
	}
	out.DrawOffered = (r.color == chess.White && r.state.BDraw) || (r.color == chess.Black && r.state.WDraw)
	// It is the engine's turn: the move before was its opponent's.
	if n := len(out.Moves); n > 0 && n == len(r.moves) {
		out.Last = out.Moves[n-1]
	}
	return out, true
}

// engineNameLocked is the engine's name as it gives it ("id name"), else
// its file's.
func (r *runner) engineNameLocked() string {
	if r.eng != nil && r.eng.Name != "" {
		return r.eng.Name
	}
	if r.engPath != "" {
		return filepath.Base(r.engPath)
	}
	return ""
}

// BotGameStart is the "lichessBotGameStart" event: a game the engine plays
// has just begun (sent only with the AI greeting on, in place of the hello
// messages). The app has the AI greet its opponent, in character.
type BotGameStart struct {
	GameID         string `json:"gameId"`
	URL            string `json:"url"`
	Me             string `json:"me"`
	Engine         string `json:"engine"`
	EnginePath     string `json:"enginePath,omitempty"`
	Opponent       string `json:"opponent"`
	OpponentRating int    `json:"opponentRating,omitempty"`
	OpponentTitle  string `json:"opponentTitle,omitempty"`
	Side           string `json:"side"` // the engine's: white or black
	Rated          bool   `json:"rated"`
	Speed          string `json:"speed,omitempty"`
	// The clock: the time each side starts with and the increment, in
	// seconds (both 0: no clock).
	Initial   int64 `json:"initial,omitempty"`
	Increment int64 `json:"increment,omitempty"`
	// The first position, and the moves already played (SAN: none, or the
	// opponent's first when the engine is Black and it has moved).
	StartFEN string   `json:"startFen"`
	Moves    []string `json:"moves"`
}

func (r *runner) gameStartLocked() BotGameStart {
	opp := r.opponent()
	out := BotGameStart{
		GameID: r.id, URL: r.url(), Me: r.b.meLocked(), Engine: r.engineNameLocked(), EnginePath: r.engPath,
		Opponent: opp.DisplayName(), OpponentRating: opp.Rating, OpponentTitle: opp.Title,
		Side: r.side(), Rated: r.rated, Speed: r.speed, Initial: r.initial, Increment: r.increment,
		StartFEN: r.startFEN, Moves: []string{},
	}
	pos := r.start
	for _, u := range r.moves {
		mv, err := parseMove(&pos, u)
		if err != nil {
			break
		}
		out.Moves = append(out.Moves, pos.SAN(mv))
		pos = pos.Make(mv)
	}
	return out
}

// BotGameEnd is the "lichessBotGameEnd" event: a game the engine played is
// over (not aborted). The app uses it for the engine's last chat message,
// on how the game ended and how it went, written by the AI in character.
type BotGameEnd struct {
	GameID         string `json:"gameId"`
	URL            string `json:"url"`
	Me             string `json:"me"`
	Engine         string `json:"engine"`
	Opponent       string `json:"opponent"`
	OpponentRating int    `json:"opponentRating,omitempty"`
	OpponentTitle  string `json:"opponentTitle,omitempty"`
	Side           string `json:"side"` // the engine's: white or black
	Rated          bool   `json:"rated"`
	Speed          string `json:"speed,omitempty"`
	// Result: 1-0, 0-1 or 1/2-1/2. Outcome: the engine's own, won, lost or
	// drawn. Reason: how, in words ("Black wins by checkmate"); Status:
	// Lichess's word for it (mate, resign, outoftime, draw, stalemate, …).
	Result  string `json:"result"`
	Outcome string `json:"outcome"`
	Reason  string `json:"reason"`
	Status  string `json:"status"`
	// The game: its first position, the moves (SAN) and the last position.
	StartFEN string   `json:"startFen"`
	Moves    []string `json:"moves"`
	FEN      string   `json:"fen"`
	// What the engine thought as it went: its evaluation at each of its
	// moves, from White's side.
	Evals []BotEval `json:"evals,omitempty"`
}

// BotEval is the engine's evaluation when it played the move at Ply (0:
// White's first), from White's side.
type BotEval struct {
	Ply    int    `json:"ply"`
	Move   string `json:"move"` // SAN
	CP     int    `json:"cp"`
	IsMate bool   `json:"isMate,omitempty"`
	Mate   int    `json:"mate,omitempty"`
}

// gameEndLocked describes a game the engine played that has just ended.
func (r *runner) gameEndLocked(status string) BotGameEnd {
	opp := r.opponent()
	out := BotGameEnd{
		GameID: r.id, URL: r.url(), Me: r.b.meLocked(), Engine: r.engineNameLocked(),
		Opponent: opp.DisplayName(), OpponentRating: opp.Rating, OpponentTitle: opp.Title,
		Side: r.side(), Rated: r.rated, Speed: r.speed,
		Result: r.result, Reason: r.reason, Status: status,
		StartFEN: r.startFEN, FEN: r.pos.FEN(),
	}
	switch {
	case r.result == "1/2-1/2":
		out.Outcome = "drawn"
	case (r.result == "1-0") == (r.color == chess.White):
		out.Outcome = "won"
	default:
		out.Outcome = "lost"
	}
	pos := r.start
	out.Moves = make([]string, 0, len(r.moves))
	for i, u := range r.moves {
		mv, err := parseMove(&pos, u)
		if err != nil {
			break
		}
		san := pos.SAN(mv)
		out.Moves = append(out.Moves, san)
		if c, ok := r.chosen[i]; ok && c.HasEval {
			out.Evals = append(out.Evals, BotEval{Ply: i, Move: san, CP: c.CP, IsMate: c.IsMate, Mate: c.Mate})
		}
		pos = pos.Make(mv)
	}
	return out
}
