package uci

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestParseTelemetry(t *testing.T) {
	line := TelemetryPrefix + `{"v":1,"kind":"iter","t":1234,"nodes":5000000,"nps":4100000,"depth":22,"seldepth":31,` +
		`"hashfull":417,"threads":[22,21,23],"pondering":false,"best":"e2e4",` +
		`"root":[{"m":"e2e4","e":0.412,"s":"cp 23"},{"m":"d2d4","e":0.3,"s":"mate -3"},{"m":"g1f3","e":0.01,"s":null}],` +
		`"tm":{"soft":2000,"hard":6000,"target":1800.5,"falling":1.1,"reduction":0.9,"instability":1.25,"effort":0.8,"bmc":0.5},` +
		`"later":{"a":[1,2]},"v2only":"x"}`
	tl, ok := parseTelemetry(line)
	if !ok {
		t.Fatal("not parsed")
	}
	if tl.V != 1 || tl.Kind != "iter" || tl.T != 1234 || tl.Nodes != 5000000 || tl.NPS != 4100000 ||
		tl.Depth != 22 || tl.SelDepth != 31 || tl.Hashfull != 417 || tl.Pondering || tl.Best != "e2e4" {
		t.Fatalf("fields: %+v", tl)
	}
	if len(tl.Threads) != 3 || tl.Threads[2] != 23 {
		t.Fatalf("threads: %v", tl.Threads)
	}
	if len(tl.Root) != 3 || tl.Root[0].Move != "e2e4" || tl.Root[0].Effort != 0.412 || *tl.Root[0].Score != "cp 23" ||
		*tl.Root[1].Score != "mate -3" || tl.Root[2].Score != nil {
		t.Fatalf("root: %+v", tl.Root)
	}
	tm := tl.TM
	if tm == nil || tm.Soft != 2000 || tm.Hard != 6000 || tm.Target == nil || *tm.Target != 1800.5 ||
		tm.Falling != 1.1 || tm.Reduction != 0.9 || tm.Instability != 1.25 || tm.Effort != 0.8 || tm.BMC != 0.5 {
		t.Fatalf("tm: %+v", tm)
	}
}

func TestParseTelemetryNulls(t *testing.T) {
	// A tick while pondering in analysis: no best move yet, no clock, no target.
	tl, ok := parseTelemetry(TelemetryPrefix + `{"v":1,"kind":"tick","t":95,"nodes":1,"nps":0,"depth":0,"seldepth":0,` +
		`"hashfull":0,"threads":[],"pondering":true,"best":null,"root":[],"tm":null}`)
	if !ok || tl.Best != "" || tl.TM != nil || !tl.Pondering || len(tl.Root) != 0 {
		t.Fatalf("%v %+v", ok, tl)
	}
	tl, ok = parseTelemetry(TelemetryPrefix + `{"v":1,"kind":"tick","t":5,"tm":{"soft":100,"hard":300,"target":null,` +
		`"falling":1,"reduction":1,"instability":1,"effort":1,"bmc":0}}`)
	if !ok || tl.TM == nil || tl.TM.Target != nil || tl.TM.Soft != 100 {
		t.Fatalf("no target: %v %+v", ok, tl.TM)
	}
	// Later versions keep being read.
	if tl, ok := parseTelemetry(TelemetryPrefix + `{"v":2,"kind":"newkind","t":7,"extra":true}`); !ok || tl.V != 2 || tl.T != 7 {
		t.Fatalf("v2: %v %+v", ok, tl)
	}
	// Shares are kept within 0..1, moves without names dropped.
	tl, ok = parseTelemetry(TelemetryPrefix + `{"v":1,"root":[{"m":"e2e4","e":1.7},{"m":"","e":0.2},{"m":"d2d4","e":-0.1}]}`)
	if !ok || len(tl.Root) != 2 || tl.Root[0].Effort != 1 || tl.Root[1].Effort != 0 {
		t.Fatalf("root clamp: %+v", tl.Root)
	}
}

func TestParseTelemetryMalformed(t *testing.T) {
	for _, line := range []string{
		TelemetryPrefix + `{"v":1,"kind":"tick"`,         // cut short
		TelemetryPrefix + `not json`,                     // not JSON
		TelemetryPrefix + `[1,2,3]`,                      // not an object
		TelemetryPrefix + `{"kind":"tick","t":5}`,        // no version
		TelemetryPrefix + `{"v":0,"kind":"tick"}`,        // version 0
		TelemetryPrefix + `{"v":1,"nodes":"many"}`,       // wrong type
		TelemetryPrefix + `{"v":1,"threads":"8"}`,        // wrong type
		TelemetryPrefix + `{"v":1,"root":[{"m":5}]}`,     // wrong type
		TelemetryPrefix + `{"v":1,"tm":{"soft":"soon"}}`, // wrong type
		TelemetryPrefix,                                      // nothing
		"info string esper telemetryx {\"v\":1}",             // another message
		"info string other telemetry {\"v\":1}",              // another engine's
		"info depth 3 string esper telemetry {\"v\":1}",      // not at the start
		strings.TrimSuffix(TelemetryPrefix, " ") + `{"v":1}`, // no space
	} {
		if tl, ok := parseTelemetry(line); ok {
			t.Errorf("%q parsed: %+v", line, tl)
		}
	}
}

func TestParseScore(t *testing.T) {
	for _, c := range []struct {
		in       string
		cp, mate int
		isMate   bool
		ok       bool
	}{
		{"cp 23", 23, 0, false, true},
		{"cp -150", -150, 0, false, true},
		{"mate 3", 0, 3, true, true},
		{"mate -2", 0, -2, true, true},
		{"cp", 0, 0, false, false},
		{"cp x", 0, 0, false, false},
		{"lowerbound 3", 0, 0, false, false},
		{"", 0, 0, false, false},
	} {
		cp, isMate, mate, ok := ParseScore(c.in)
		if cp != c.cp || isMate != c.isMate || mate != c.mate || ok != c.ok {
			t.Errorf("%q: %d %v %d %v", c.in, cp, isMate, mate, ok)
		}
	}
}

func TestTelemetrySync(t *testing.T) {
	// Without the option: never sent.
	plain := &Engine{Options: []Option{{Name: "Hash", Type: "spin", Default: "16"}}}
	plain.noteTelemetry(nil)
	if cmds := plain.TelemetrySync(true, true); cmds != nil {
		t.Fatalf("no option: %v", cmds)
	}
	// Another type of option by that name is not it.
	other := &Engine{Options: []Option{{Name: "Telemetry", Type: "string", Default: ""}}}
	if cmds := other.TelemetrySync(true, true); cmds != nil {
		t.Fatalf("string option: %v", cmds)
	}
	e := &Engine{Options: []Option{{Name: "Telemetry", Type: "check", Default: "false"}}}
	e.noteTelemetry(nil)
	// Not shown: off, as by default.
	if cmds := e.TelemetrySync(false, false); cmds != nil {
		t.Fatalf("not shown: %v", cmds)
	}
	// Its window shown: on, for the time budget, visualizer or not.
	if cmds := e.TelemetrySync(false, true); len(cmds) != 1 || cmds[0] != "setoption name Telemetry value true" {
		t.Fatalf("shown: %v", cmds)
	}
	if cmds := e.TelemetrySync(true, true); cmds != nil {
		t.Fatalf("on again: %v", cmds)
	}
	if cmds := e.TelemetrySync(true, false); len(cmds) != 1 || cmds[0] != "setoption name Telemetry value false" {
		t.Fatalf("hidden: %v", cmds)
	}
	// Saved options that turn it on are what the engine has.
	e.OptionChanges(map[string]string{"telemetry": "true"})
	if cmds := e.TelemetrySync(false, true); cmds != nil {
		t.Fatalf("on by the options: %v", cmds)
	}
	// Turned off in the options: off with the visualizer hidden, on with it shown.
	e.OptionChanges(map[string]string{"telemetry": "false"})
	if cmds := e.TelemetrySync(false, true); cmds != nil {
		t.Fatalf("chosen off: %v", cmds)
	}
	if cmds := e.TelemetrySync(true, true); len(cmds) != 1 || cmds[0] != "setoption name Telemetry value true" {
		t.Fatalf("chosen off, visualizer shown: %v", cmds)
	}
	// No longer set in the options: on again while shown.
	e.OptionChanges(map[string]string{})
	if cmds := e.TelemetrySync(false, true); len(cmds) != 1 || cmds[0] != "setoption name Telemetry value true" {
		t.Fatalf("option cleared: %v", cmds)
	}
	// Unknown (never noted): sent.
	fresh := &Engine{Options: []Option{{Name: "Telemetry", Type: "check", Default: "false"}}}
	if cmds := fresh.TelemetrySync(false, false); len(cmds) != 1 {
		t.Fatalf("unknown: %v", cmds)
	}
}

// The telemetry of a running engine reaches OnTelemetry, never OnString, and
// only once the option is on; malformed lines are dropped.
func TestTelemetryFromEngine(t *testing.T) {
	path := filepath.Join(t.TempDir(), "telemetryengine")
	if out, err := exec.Command("go", "build", "-o", path, "../cmd/telemetryengine").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	var mu sync.Mutex
	var got []Telemetry
	var texts []string
	best := make(chan string, 4)
	e, err := Start(path, nil, Handlers{
		OnTelemetry: func(tl Telemetry) { mu.Lock(); got = append(got, tl); mu.Unlock() },
		OnString:    func(s string) { mu.Lock(); texts = append(texts, s); mu.Unlock() },
		OnBestMove:  func(m string) { best <- m },
	})
	if err != nil {
		t.Fatal(err)
	}
	defer e.Quit()
	if err := e.ApplyOptions(nil); err != nil {
		t.Fatal(err)
	}
	if !e.HasTelemetry() {
		t.Fatal("option not listed")
	}
	search := func() {
		t.Helper()
		e.Go("position startpos", "go movetime 350")
		select {
		case <-best:
		case <-time.After(5 * time.Second):
			t.Fatal("no bestmove")
		}
	}
	search()
	mu.Lock()
	if len(got) != 0 {
		t.Fatalf("telemetry while off: %d", len(got))
	}
	mu.Unlock()
	for _, c := range e.TelemetrySync(true, true) {
		e.Send(c)
	}
	search()
	mu.Lock()
	defer mu.Unlock()
	var ticks, iters int
	for _, tl := range got {
		switch tl.Kind {
		case "tick":
			ticks++
		case "iter":
			iters++
		}
		if tl.V != 1 || len(tl.Threads) != 4 || tl.TM != nil {
			t.Fatalf("telemetry: %+v", tl)
		}
	}
	if ticks < 2 || iters < 2 {
		t.Fatalf("ticks %d iters %d", ticks, iters)
	}
	for _, s := range texts {
		if strings.Contains(s, "telemetry") {
			t.Fatalf("telemetry reached OnString: %q", s)
		}
	}
}

// The real thing: with ESPER_TELEMETRY_ENGINE naming an Esper build, its
// telemetry over a short search on the clock is read whole.
func TestTelemetryFromEsper(t *testing.T) {
	path := os.Getenv("ESPER_TELEMETRY_ENGINE")
	if path == "" {
		t.Skip("ESPER_TELEMETRY_ENGINE not set")
	}
	var mu sync.Mutex
	var got []Telemetry
	best := make(chan string, 1)
	e, err := Start(path, nil, Handlers{
		OnTelemetry: func(tl Telemetry) { mu.Lock(); got = append(got, tl); mu.Unlock() },
		OnString: func(s string) {
			if strings.Contains(s, "telemetry") {
				t.Errorf("telemetry reached OnString: %q", s)
			}
		},
		OnBestMove: func(m string) { best <- m },
	})
	if err != nil {
		t.Fatal(err)
	}
	defer e.Quit()
	if err := e.ApplyOptions(map[string]string{"Threads": "2"}); err != nil {
		t.Fatal(err)
	}
	if !e.HasTelemetry() {
		t.Fatal("no Telemetry option")
	}
	for _, c := range e.TelemetrySync(true, true) {
		e.Send(c)
	}
	e.Go("position startpos moves e2e4", "go wtime 20000 btime 20000")
	select {
	case <-best:
	case <-time.After(10 * time.Second):
		t.Fatal("no bestmove")
	}
	mu.Lock()
	defer mu.Unlock()
	kinds := map[string]int{}
	for _, tl := range got {
		kinds[tl.Kind]++
		if tl.V < 1 || len(tl.Threads) != 2 || tl.TM == nil || tl.TM.Hard < tl.TM.Soft || len(tl.Root) == 0 || (tl.V >= 2 && len(tl.Act) != 2) {
			t.Fatalf("telemetry: %+v", tl)
		}
	}
	if kinds["tick"] == 0 || kinds["iter"] == 0 {
		t.Fatalf("kinds: %v", kinds)
	}
	t.Logf("%d lines: %v; last %+v", len(got), kinds, got[len(got)-1])
}

func TestParseTelemetryBook(t *testing.T) {
	tl, ok := parseTelemetry(TelemetryPrefix + `{"v":3,"kind":"book","move":"e2e4","source":"book","book":"Esper book"}`)
	if !ok || tl.Kind != "book" || tl.Move != "e2e4" || tl.Source != "book" || tl.Book != "Esper book" {
		t.Fatalf("book line: %+v %v", tl, ok)
	}
	// Without the move or the book's name it says nothing.
	for _, bad := range []string{
		`{"v":3,"kind":"book","source":"book","book":"Esper book"}`,
		`{"v":3,"kind":"book","move":"e2e4","source":"book"}`,
	} {
		if _, ok := parseTelemetry(TelemetryPrefix + bad); ok {
			t.Errorf("parsed %s", bad)
		}
	}
}
