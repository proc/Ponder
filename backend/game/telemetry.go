package game

import (
	"board/backend/chess"
	"board/backend/uci"
)

// EngineTelemetry is sent to the UI as the "engineTelemetry" event: what an
// engine that reports its search in detail (Esper, with its Telemetry
// option) says of it, for the engine window's visualizer. Moves are in SAN
// (UCI when they cannot be read in the position), scores from White's side
// as in EngineInfo.
type EngineTelemetry struct {
	Side      string              `json:"side"`
	Ply       int                 `json:"ply"`
	Pondering bool                `json:"pondering,omitempty"`
	Kind      string              `json:"kind"` // "tick", "iter" or "book"
	T         int64               `json:"t"`    // ms since the search began
	Nodes     int64               `json:"nodes"`
	NPS       int64               `json:"nps"`
	Depth     int                 `json:"depth"`
	SelDepth  int                 `json:"seldepth"`
	Hashfull  int                 `json:"hashfull"`
	Threads   []int               `json:"threads"`
	Best      string              `json:"best,omitempty"`
	Root      []RootMove          `json:"root"`
	TM        *uci.TimeManagement `json:"tm"`
	// Act: what each thread is doing, when the engine says.
	Act []ThreadAct `json:"act,omitempty"`
	// Kind "book": the move played from an opening book (SAN), where it
	// came from ("book", "sharp" or "prep") and the book's name.
	Move   string `json:"move,omitempty"`
	Source string `json:"source,omitempty"`
	Book   string `json:"book,omitempty"`
}

// ThreadAct is what a thread is doing: the line it is down from the root,
// in SAN (as far as it reads as a line in the position; Null when it goes
// on with a null move), its ply, the depth of its iteration, its selective
// depth, the root move's number, whether it is in quiescence, its nodes.
type ThreadAct struct {
	Path     []string `json:"path"`
	Null     bool     `json:"null,omitempty"`
	Ply      int      `json:"ply"`
	Depth    int      `json:"depth"`
	SelDepth int      `json:"seldepth"`
	MoveNo   int      `json:"moveNo"`
	QSearch  bool     `json:"qs,omitempty"`
	Nodes    int64    `json:"nodes"`
}

// threadLine reads a thread's moves from pos, up to the first that is not a
// move there (a line read while the thread moved on) or a null move.
func threadLine(pos chess.Position, moves []string) (line []string, null bool) {
	line = make([]string, 0, len(moves))
	for _, m := range moves {
		if m == "0000" {
			return line, true
		}
		mv, err := pos.ParseUCIMove(m)
		if err != nil {
			break
		}
		line = append(line, pos.SAN(mv))
		pos = pos.Make(mv)
	}
	return line, false
}

// RootMove is a root move of the search and the share of the effort spent on it.
type RootMove struct {
	SAN     string  `json:"san"`
	UCI     string  `json:"uci"`
	Effort  float64 `json:"e"`
	HasEval bool    `json:"hasEval"`
	CP      int     `json:"cp"`
	IsMate  bool    `json:"isMate"`
	Mate    int     `json:"mate"`
}

// NewEngineTelemetry reads t, from the engine playing side, whose search
// starts from pos (the position it is searching: when it ponders, the one
// after the reply it expects).
func NewEngineTelemetry(side chess.Color, ply int, pondering bool, t uci.Telemetry, pos chess.Position) EngineTelemetry {
	san := func(m string) string {
		if mv, err := pos.ParseUCIMove(m); err == nil {
			return pos.SAN(mv)
		}
		return m
	}
	out := EngineTelemetry{
		Side: colorNames[side], Ply: ply, Pondering: pondering, Kind: t.Kind, T: t.T,
		Nodes: t.Nodes, NPS: t.NPS, Depth: t.Depth, SelDepth: t.SelDepth, Hashfull: t.Hashfull,
		Threads: t.Threads, TM: t.TM, Root: make([]RootMove, 0, len(t.Root)),
	}
	if out.Threads == nil {
		out.Threads = []int{}
	}
	if t.Best != "" {
		out.Best = san(t.Best)
	}
	if t.Kind == "book" {
		out.Move, out.Source, out.Book = san(t.Move), t.Source, t.Book
	}
	for _, r := range t.Root {
		rm := RootMove{SAN: san(r.Move), UCI: r.Move, Effort: r.Effort}
		if r.Score != nil {
			if cp, isMate, mate, ok := uci.ParseScore(*r.Score); ok {
				rm.HasEval, rm.CP, rm.IsMate, rm.Mate = true, cp, isMate, mate
				if side == chess.Black {
					rm.CP, rm.Mate = -rm.CP, -rm.Mate
				}
			}
		}
		out.Root = append(out.Root, rm)
	}
	for _, a := range t.Act {
		line, null := threadLine(pos, a.Path)
		out.Act = append(out.Act, ThreadAct{
			Path: line, Null: null, Ply: a.Ply, Depth: a.Depth, SelDepth: a.SelDepth,
			MoveNo: a.MoveNo, QSearch: a.QSearch, Nodes: a.Nodes,
		})
	}
	return out
}
