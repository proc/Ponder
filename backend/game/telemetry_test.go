package game

import (
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"board/backend/chess"
	"board/backend/uci"
)

func TestNewEngineTelemetry(t *testing.T) {
	pos, _ := chess.ParseFEN(chess.StartFEN)
	e4, _ := pos.ParseUCIMove("e2e4")
	pos = pos.Make(e4)
	cp, mate := "cp 30", "mate 2"
	in := uci.Telemetry{V: 1, Kind: "tick", T: 400, Best: "g8f6", Threads: []int{9, 8},
		Root: []uci.RootEffort{{Move: "g8f6", Effort: 0.6, Score: &cp}, {Move: "e7e5", Effort: 0.3, Score: &mate}, {Move: "z9z9", Effort: 0.1}}}
	out := NewEngineTelemetry(chess.Black, 1, false, in, pos)
	if out.Side != "black" || out.Ply != 1 || out.Best != "Nf6" || out.T != 400 || len(out.Threads) != 2 {
		t.Fatalf("%+v", out)
	}
	r := out.Root
	// Scores from White's side; a move it cannot read stays in UCI.
	if r[0].SAN != "Nf6" || r[0].UCI != "g8f6" || !r[0].HasEval || r[0].CP != -30 ||
		r[1].SAN != "e5" || !r[1].IsMate || r[1].Mate != -2 || r[2].SAN != "z9z9" || r[2].HasEval {
		t.Fatalf("root: %+v", r)
	}
	if out := NewEngineTelemetry(chess.White, 0, false, uci.Telemetry{V: 1}, pos); out.Threads == nil || out.Root == nil {
		t.Fatal("empty lists must be lists, not null")
	}
}

type teleRecorder struct {
	mu   sync.Mutex
	tele []EngineTelemetry
	strs []EngineString
}

func (r *teleRecorder) emit(event string, data any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	switch v := data.(type) {
	case EngineTelemetry:
		if event != "engineTelemetry" {
			panic(event)
		}
		r.tele = append(r.tele, v)
	case EngineString:
		r.strs = append(r.strs, v)
	}
}

// The engine of a game sends its telemetry while the visualizer is shown,
// and only then.
func TestGameTelemetry(t *testing.T) {
	path := filepath.Join(t.TempDir(), "telemetryengine")
	if out, err := exec.Command("go", "build", "-o", path, "../cmd/telemetryengine").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	defer uci.SetTelemetryWanted(false)
	play := func(wanted bool) *teleRecorder {
		t.Helper()
		uci.SetTelemetryWanted(wanted)
		r := &teleRecorder{}
		m := NewManager(r.emit)
		defer m.Shutdown()
		err := m.NewGame(Config{
			White: human(TimeControl{Kind: "none"}),
			Black: PlayerConfig{Type: "engine", Name: "Tele", EnginePath: path, TimeControl: clock(Stage{BaseMs: 12000})},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := m.Move("e2e4"); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) && len(m.State().Moves) < 2 {
			time.Sleep(20 * time.Millisecond)
		}
		if len(m.State().Moves) < 2 {
			t.Fatal("the engine did not move")
		}
		m.Abort()
		return r
	}
	r := play(false)
	if len(r.tele) != 0 {
		t.Fatalf("telemetry with the visualizer hidden: %d", len(r.tele))
	}
	r = play(true)
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.tele) < 2 {
		t.Fatalf("telemetry events: %d", len(r.tele))
	}
	var clocked bool
	for _, tl := range r.tele {
		if tl.Side != "black" || tl.Ply != 1 || len(tl.Root) == 0 || tl.Root[0].SAN == tl.Root[0].UCI {
			t.Fatalf("event: %+v", tl)
		}
		if tl.TM != nil && tl.TM.Soft > 0 && tl.TM.Hard >= tl.TM.Soft {
			clocked = true
		}
	}
	if !clocked {
		t.Error("no clock in the telemetry of a game on the clock")
	}
	if len(r.strs) != 0 {
		t.Errorf("telemetry reached the engine's messages: %+v", r.strs)
	}
}
