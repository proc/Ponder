package uci

import (
	"strings"
	"testing"
)

func TestParseHashfull(t *testing.T) {
	in, ok := parseInfo(strings.Fields("info depth 12 score cp 5 nodes 100 hashfull 374 pv e2e4"))
	if !ok || !in.HasHashfull || in.Hashfull != 374 {
		t.Fatalf("hashfull: %+v", in)
	}
	in, _ = parseInfo(strings.Fields("info depth 12 score cp 5 pv e2e4"))
	if in.HasHashfull {
		t.Fatal("hashfull without one sent")
	}
}

func TestHashMB(t *testing.T) {
	e := &Engine{Options: []Option{{Name: "Threads", Type: "spin", Default: "1"}, {Name: "Hash", Type: "spin", Default: "16"}}}
	e.noteHash(nil)
	if e.HashMB() != 16 {
		t.Fatalf("default: %d", e.HashMB())
	}
	e.OptionChanges(map[string]string{"hash": "256"})
	if e.HashMB() != 256 {
		t.Fatalf("set: %d", e.HashMB())
	}
	e.OptionChanges(map[string]string{})
	if e.HashMB() != 16 {
		t.Fatalf("back to default: %d", e.HashMB())
	}
}

func TestThreads(t *testing.T) {
	e := &Engine{Options: []Option{{Name: "Threads", Type: "spin", Default: "1"}, {Name: "Hash", Type: "spin", Default: "16"}}}
	e.noteHash(nil)
	if n := e.threads.Load(); n != 1 {
		t.Fatalf("default: %d", n)
	}
	e.OptionChanges(map[string]string{"threads": "8"})
	if n := e.threads.Load(); n != 8 || e.HashMB() != 16 {
		t.Fatalf("set: threads %d hash %d", n, e.HashMB())
	}
}

func TestParseCurrMove(t *testing.T) {
	in, ok := parseInfo(strings.Fields("info depth 24 seldepth 31 currmove g1f3 currmovenumber 3 nodes 5000"))
	if !ok || in.CurrMove != "g1f3" || in.CurrMoveNumber != 3 || in.SelDepth != 31 || in.Nodes != 5000 {
		t.Fatalf("currmove: %+v", in)
	}
}

// Progress lines deep in an iteration, with no depth or score, still count:
// without them a long search looks frozen.
func TestParseInfoProgressOnly(t *testing.T) {
	for _, line := range []string{
		"info nodes 123456789 nps 2000000 hashfull 987 time 61000",
		"info currmove e2e4 currmovenumber 7",
		"info hashfull 999",
	} {
		if _, ok := parseInfo(strings.Fields(line)); !ok {
			t.Errorf("%q: not read", line)
		}
	}
	if _, ok := parseInfo(strings.Fields("info nodes 0")); ok {
		t.Error(`"info nodes 0" read`)
	}
}
