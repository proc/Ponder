package chess

import (
	"strings"
	"testing"
)

func perft(p Position, depth int) int {
	if depth == 0 {
		return 1
	}
	n := 0
	for _, m := range p.LegalMoves() {
		n += perft(p.Make(m), depth-1)
	}
	return n
}

func TestPerft(t *testing.T) {
	cases := []struct {
		fen   string
		depth int
		nodes int
	}{
		{StartFEN, 4, 197281},
		{"r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", 3, 97862},
		{"8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", 5, 674624},
		{"r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", 4, 422333},
		{"rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", 3, 62379},
		{"r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10", 3, 89890},
	}
	for _, c := range cases {
		p, err := ParseFEN(c.fen)
		if err != nil {
			t.Fatal(err)
		}
		if got := p.FEN(); got != c.fen {
			t.Errorf("FEN round trip: got %q want %q", got, c.fen)
		}
		if got := perft(p, c.depth); got != c.nodes {
			t.Errorf("perft(%q, %d) = %d, want %d", c.fen, c.depth, got, c.nodes)
		}
	}
}

func TestSAN(t *testing.T) {
	cases := []struct{ fen, uci, san string }{
		{StartFEN, "g1f3", "Nf3"},
		{"r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", "e1g1", "O-O"},
		{"r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", "d5e6", "dxe6"},
		{"4k3/8/8/8/8/8/4K3/R6R w - - 0 1", "a1d1", "Rad1"},
		{"4k3/8/8/R7/8/8/8/R3K3 w - - 0 1", "a1a3", "R1a3"},
		{"6k1/P7/8/8/8/8/8/4K3 w - - 0 1", "a7a8q", "a8=Q+"},
		{"6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1", "a1a8", "Ra8#"},
	}
	for _, c := range cases {
		p, _ := ParseFEN(c.fen)
		m, err := p.ParseUCIMove(c.uci)
		if err != nil {
			t.Fatal(err)
		}
		if got := p.SAN(m); got != c.san {
			t.Errorf("SAN(%s) = %s, want %s", c.uci, got, c.san)
		}
	}
}

func TestMaterial(t *testing.T) {
	cases := []struct {
		fen  string
		dead bool
	}{
		{"4k3/8/8/8/8/8/8/4K3 w - - 0 1", true},
		{"4k3/8/8/8/8/8/8/4KN2 w - - 0 1", true},
		{"4k3/8/8/8/8/8/8/2B1KB2 w - - 0 1", false},
		{"4kb2/8/8/8/8/8/8/4KB2 w - - 0 1", false},
		{"4k1b1/8/8/8/8/8/8/4KB2 w - - 0 1", true},
		{"4k3/8/8/8/8/8/P7/4K3 w - - 0 1", false},
	}
	for _, c := range cases {
		p, _ := ParseFEN(c.fen)
		if got := p.InsufficientMaterial(); got != c.dead {
			t.Errorf("InsufficientMaterial(%q) = %v, want %v", c.fen, got, c.dead)
		}
	}
}

func TestPerft960(t *testing.T) {
	for _, c := range perft960 {
		p, err := ParseFEN(c.fen)
		if err != nil {
			t.Fatalf("%s: %v", c.fen, err)
		}
		if p.Chess960 == strings.Contains(c.fen, " KQ") {
			t.Errorf("%s: Chess960 %v", c.fen, p.Chess960)
		}
		for d, want := range c.nodes {
			if testing.Short() && d >= 3 {
				break
			}
			if got := perft(p, d+1); got != want {
				t.Errorf("perft(%q, %d) = %d, want %d", c.fen, d+1, got, want)
				break
			}
		}
	}
}

func TestChess960Castling(t *testing.T) {
	// X-FEN: KQkq name the outermost rooks; written back as files.
	p, err := ParseFEN("bqnbrkrn/pppppppp/8/8/8/8/PPPPPPPP/BQNBRKRN w KQkq - 0 1")
	if err != nil {
		t.Fatal(err)
	}
	if !p.Chess960 || p.FEN() != "bqnbrkrn/pppppppp/8/8/8/8/PPPPPPPP/BQNBRKRN w GEge - 0 1" {
		t.Fatalf("got %q (960 %v)", p.FEN(), p.Chess960)
	}
	// The standard start stays standard unless it is marked Chess960.
	s, _ := ParseFEN(StartFEN)
	if s.Chess960 || s.FEN() != StartFEN {
		t.Fatalf("standard start: %q", s.FEN())
	}
	s.Chess960 = true
	if s.FEN() != "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w HAha - 0 1" {
		t.Fatalf("standard start as 960: %q", s.FEN())
	}
	// King g1 and rook h1 castle king onto rook; the king may stay put.
	p, _ = ParseFEN("4k3/8/8/8/8/8/8/R5KR w HA - 0 1")
	for _, c := range []struct{ uci, san, fen string }{
		{"g1h1", "O-O", "4k3/8/8/8/8/8/8/R4RK1 b - - 1 1"},
		{"g1a1", "O-O-O", "4k3/8/8/8/8/8/8/2KR3R b - - 1 1"},
	} {
		m, err := p.ParseUCIMove(c.uci)
		if err != nil {
			t.Fatal(err)
		}
		if san := p.SAN(m); san != c.san {
			t.Errorf("%s: SAN %q, want %q", c.uci, san, c.san)
		}
		if n := p.Make(m); n.FEN() != c.fen {
			t.Errorf("%s: %q, want %q", c.uci, n.FEN(), c.fen)
		}
	}
	// A rook move gives up only its own right.
	m, _ := p.ParseUCIMove("h1h2")
	if n := p.Make(m); n.FEN() != "4k3/8/8/8/8/8/7R/R5K1 b A - 1 1" {
		t.Errorf("rook move: %q", n.FEN())
	}
}
