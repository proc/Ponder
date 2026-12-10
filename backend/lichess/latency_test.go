package lichess

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLatencyLog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "lichess-latency.log")
	t.Setenv("PONDER_LATENCY_LOG", path)
	// As in TestPonderHitAndMiss: a hit, then a miss.
	reply := func(sorted []string, ply int) string {
		if ply == 1 {
			return sorted[0]
		}
		return sorted[len(sorted)-1]
	}
	ponderGame(t, true, reply,
		startPos, "go wtime",
		"ponderhit",
		"stop",
		startPos+" moves a2a3 a7a5 ", "go wtime",
	)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	t.Log("\n" + text)
	var moves, hits int
	for _, l := range strings.Split(strings.TrimSpace(text), "\n") {
		if !strings.Contains(l, " ply ") {
			continue
		}
		moves++
		if strings.HasSuffix(l, " ponderhit") {
			hits++
		}
		for _, f := range []string{" clock ", " stream ", " engine ", " send ", " post ", " total "} {
			if !strings.Contains(l, f) {
				t.Errorf("line %q has no%s", l, f)
			}
		}
	}
	if moves < 2 || hits < 1 {
		t.Errorf("%d moves timed, %d of them ponder hits; want at least 2 and 1", moves, hits)
	}
	if !strings.Contains(text, " summary vs ") || !strings.Contains(text, " charged ") {
		t.Errorf("no game summary with what Lichess charged:\n%s", text)
	}
}

func TestLatencyLogOff(t *testing.T) {
	t.Setenv("PONDER_LATENCY_LOG", "")
	var g gameLatency
	g.started(0, false, 1000, time.Now(), time.Now())
	if g.pending != nil {
		t.Error("a move was timed with no log to write it to")
	}
}
