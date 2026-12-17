package uci

import (
	"encoding/json"
	"strconv"
	"strings"
	"sync/atomic"
)

// Esper's search telemetry: with its check option Telemetry on, it sends
//
//	info string esper telemetry {JSON}
//
// about every 100 ms while it searches (kind "tick", pondering too) and as
// each iteration completes (kind "iter"). From version 3, a move it plays
// from an opening book instead of searching comes with a line of kind
// "book": the move, where it came from and the book's name. Engines without
// the option never send it, and it is turned on only where Ponder shows its
// visualizer or the engine's window.

// TelemetryPrefix starts every telemetry line.
const TelemetryPrefix = "info string esper telemetry "

// TelemetryOption is the check option that turns the telemetry on.
const TelemetryOption = "Telemetry"

// Telemetry is one telemetry line. Fields a later version adds are ignored.
type Telemetry struct {
	V         int             `json:"v"`
	Kind      string          `json:"kind"` // "tick", "iter" or "book"
	T         int64           `json:"t"`    // ms since the search began
	Nodes     int64           `json:"nodes"`
	NPS       int64           `json:"nps"`
	Depth     int             `json:"depth"`
	SelDepth  int             `json:"seldepth"`
	Hashfull  int             `json:"hashfull"` // permille
	Threads   []int           `json:"threads"`  // each thread's completed depth
	Pondering bool            `json:"pondering"`
	Best      string          `json:"best"` // UCI; "" when none
	Root      []RootEffort    `json:"root"` // up to 12, by effort
	TM        *TimeManagement `json:"tm"`   // nil when the clock is not managing the search
	// Act: what each thread is doing (version 2 on), thread by thread.
	Act []ThreadActivity `json:"act"`
	// Kind "book" (version 3 on): the move played from a book (UCI), where
	// it came from ("book", "sharp": the book's decisive-openings overlay,
	// "prep": the engine's own preparation) and the book's name.
	Move   string `json:"move"`
	Source string `json:"source"`
	Book   string `json:"book"`
}

// ThreadActivity is what a thread was doing as the line was written: the
// moves from the root to the node it was at (UCI, its first few; "0000" a
// null move), its ply, the depth of its iteration, its selective depth,
// the root move's number, whether it was in quiescence, and its nodes. The
// engine reads it from the thread as it goes, so a line may mix two
// moments: its moves are checked where they are read.
type ThreadActivity struct {
	Path     []string `json:"p"`
	Ply      int      `json:"ply"`
	Depth    int      `json:"d"`
	SelDepth int      `json:"sd"`
	MoveNo   int      `json:"mn"`
	QSearch  bool     `json:"qs"`
	Nodes    int64    `json:"n"`
}

// RootEffort is a root move, the share of the main thread's nodes spent
// under it (0..1) and its latest exact score, if it has one.
type RootEffort struct {
	Move   string  `json:"m"`
	Effort float64 `json:"e"`
	Score  *string `json:"s"` // "cp 23", "mate -3", or nil
}

// TimeManagement is how the engine is spending its clock, in ms: the time
// planned, the hard limit and the stop target as it stands (nil before the
// first iteration completes), and the factors that scale the target.
type TimeManagement struct {
	Soft        float64  `json:"soft"`
	Hard        float64  `json:"hard"`
	Target      *float64 `json:"target"`
	Falling     float64  `json:"falling"`
	Reduction   float64  `json:"reduction"`
	Instability float64  `json:"instability"`
	Effort      float64  `json:"effort"`
	BMC         float64  `json:"bmc"`
	// Fixed: a fixed time a move ("go movetime"): soft, hard and target are
	// all that time, and the factors mean nothing.
	Fixed bool `json:"fixed,omitempty"`
}

// ParseScore reads a UCI score ("cp 23", "mate -3"), from the side to move.
func ParseScore(s string) (cp int, isMate bool, mate int, ok bool) {
	f := strings.Fields(s)
	if len(f) != 2 {
		return 0, false, 0, false
	}
	n, err := strconv.Atoi(f[1])
	if err != nil {
		return 0, false, 0, false
	}
	switch f[0] {
	case "cp":
		return n, false, 0, true
	case "mate":
		return 0, true, n, true
	}
	return 0, false, 0, false
}

// parseTelemetry reads a telemetry line (whole, prefix included). Lines that
// are not telemetry, or not well formed, are not ok.
func parseTelemetry(line string) (Telemetry, bool) {
	payload, found := strings.CutPrefix(line, TelemetryPrefix)
	if !found {
		return Telemetry{}, false
	}
	payload = strings.TrimSpace(payload)
	if !strings.HasPrefix(payload, "{") {
		return Telemetry{}, false
	}
	var t Telemetry
	if err := json.Unmarshal([]byte(payload), &t); err != nil || t.V < 1 {
		return Telemetry{}, false
	}
	// A book move without the move is nonsense.
	if t.Kind == "book" && (t.Move == "" || t.Book == "") {
		return Telemetry{}, false
	}
	// Moves without a name are nonsense; shares are kept within 0..1.
	root := t.Root[:0]
	for _, r := range t.Root {
		if r.Move == "" {
			continue
		}
		r.Effort = min(1, max(0, r.Effort))
		root = append(root, r)
	}
	t.Root = root
	if t.TM != nil && t.TM.Soft <= 0 && t.TM.Hard <= 0 {
		t.TM = nil
	}
	return t, true
}

// telemetryWanted: the app shows the engine visualizer, which draws the
// telemetry.
var telemetryWanted atomic.Bool

// SetTelemetryWanted records whether the engine visualizer is shown.
func SetTelemetryWanted(on bool) { telemetryWanted.Store(on) }

// TelemetryWanted reports whether the engine visualizer is shown.
func TelemetryWanted() bool { return telemetryWanted.Load() }

// HasTelemetry reports whether the engine lists the Telemetry check option.
func (e *Engine) HasTelemetry() bool {
	for _, o := range e.Options {
		if o.Type == "check" && o.Name == TelemetryOption {
			return true
		}
	}
	return false
}

// TelemetrySync is what to send so that the engine's Telemetry option is
// on (or off): nothing when the engine does not list it or it is already
// so. shown: the engine's window is on screen (its game is the one shown);
// viz: its visualizer is. The engine window draws the telemetry too (the
// time budget, live speed and hash), so while it is shown the telemetry is
// on, unless the engine's options turn it off, which only the visualizer
// overrides. It records the setting as sent; the caller sends it before the
// next "go", while the engine is not searching.
func (e *Engine) TelemetrySync(viz, shown bool) []string {
	if !e.HasTelemetry() {
		return nil
	}
	on := shown && (viz || !e.telemetryRefused.Load())
	want := int32(1)
	if on {
		want = 2
	}
	if e.telemetry.Swap(want) == want {
		return nil
	}
	return []string{"setoption name " + TelemetryOption + " value " + strconv.FormatBool(on)}
}

// noteTelemetry records the Telemetry option's value: the one in applied,
// or else the engine's default.
func (e *Engine) noteTelemetry(applied []OptionSetting) {
	for _, o := range e.Options {
		if o.Type != "check" || o.Name != TelemetryOption {
			continue
		}
		v := o.Default
		for _, s := range applied {
			if strings.EqualFold(s.Name, o.Name) {
				v = s.Value
			}
		}
		refused := false
		for _, s := range applied {
			if strings.EqualFold(s.Name, o.Name) && !strings.EqualFold(strings.TrimSpace(s.Value), "true") {
				refused = true
			}
		}
		e.telemetryRefused.Store(refused)
		if strings.EqualFold(strings.TrimSpace(v), "true") {
			e.telemetry.Store(2)
		} else {
			e.telemetry.Store(1)
		}
	}
}
