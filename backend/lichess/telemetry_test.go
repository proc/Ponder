package lichess

import (
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"board/backend/game"
	"board/backend/uci"
)

// The engine of the game shown sends its telemetry while the visualizer is
// shown: on its own turn and while it ponders, its root moves read in the
// position it searches.
func TestBotTelemetry(t *testing.T) {
	engine := filepath.Join(t.TempDir(), "telemetryengine")
	if out, err := exec.Command("go", "build", "-o", engine, "../cmd/telemetryengine").CombinedOutput(); err != nil {
		t.Fatal(string(out))
	}
	uci.SetTelemetryWanted(true)
	defer uci.SetTelemetryWanted(false)
	h := newHarness(t, Policy{Casual: true, Humans: true, MaxGames: 1})
	h.cfg.Engine = EngineConfig{Name: "Telemetry Tester", Path: engine}
	h.cfg.Ponder = true
	h.fake.Delay = 400 * time.Millisecond // time for the engine to ponder
	h.connect()
	if err := h.bot.SetAutoAccept(true); err != nil {
		t.Fatal(err)
	}
	h.waitListening()
	h.fake.Challenge("Alice", false, false, 15, 0, "black", "standard") // the engine is White
	var own, pondering *game.EngineTelemetry
	for deadline := time.Now().Add(15 * time.Second); own == nil || pondering == nil; {
		if time.Now().After(deadline) {
			t.Fatalf("telemetry on its turn %v, while pondering %v", own != nil, pondering != nil)
		}
		time.Sleep(50 * time.Millisecond)
		h.mu.Lock()
		for i := range h.telemetry {
			tl := h.telemetry[i]
			if tl.Side != "white" || len(tl.Root) == 0 {
				h.mu.Unlock()
				t.Fatalf("event: %+v", tl)
			}
			for _, r := range tl.Root {
				if r.SAN == r.UCI {
					h.mu.Unlock()
					t.Fatalf("a root move not read in its position (ply %d, pondering %v): %+v", tl.Ply, tl.Pondering, r)
				}
			}
			switch {
			case tl.Pondering:
				pondering = &tl
			case tl.TM != nil:
				own = &tl
			}
		}
		h.mu.Unlock()
	}
	if own.Ply%2 != 0 || pondering.Ply%2 != 1 {
		t.Errorf("plies: own %d, pondering %d", own.Ply, pondering.Ply)
	}
}
