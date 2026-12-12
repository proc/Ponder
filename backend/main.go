// Command backend is the chess GUI's game server. It speaks JSON lines on
// stdin/stdout with the Electron main process:
//
//	request:  {"id": 1, "cmd": "newGame", "args": {...}}
//	response: {"id": 1, "ok": true, "data": ...} or {"id": 1, "ok": false, "error": "..."}
//	event:    {"event": "state", "data": {...}}
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"board/backend/analysis"
	"board/backend/binpack"
	"board/backend/chess"
	"board/backend/epdtest"
	"board/backend/game"
	"board/backend/lichess"
	"board/backend/openings"
	"board/backend/pgn"
	"board/backend/puzzles"
	"board/backend/review"
	"board/backend/tournament"
	"board/backend/uci"
)

type request struct {
	ID   int             `json:"id"`
	Cmd  string          `json:"cmd"`
	Args json.RawMessage `json:"args"`
}

type message struct {
	ID    int    `json:"id,omitempty"`
	OK    *bool  `json:"ok,omitempty"`
	Error string `json:"error,omitempty"`
	Event string `json:"event,omitempty"`
	Data  any    `json:"data,omitempty"`
}

func main() {
	out := bufio.NewWriter(os.Stdout)
	var outMu sync.Mutex
	send := func(m message) {
		outMu.Lock()
		defer outMu.Unlock()
		json.NewEncoder(out).Encode(m)
		out.Flush()
	}
	go openings.Load() // ready before the first move needs it
	emit = func(event string, data any) {
		send(message{Event: event, Data: data})
	}
	mgr := game.NewManager(emit)
	analyzer = analysis.New(emit)
	// Your own Lichess game on the board keeps it: games followed elsewhere
	// (watched, a tournament, the bot's) wait.
	playOnBoard := func() bool {
		_, kind, live := mgr.ExternalKind()
		return kind == "play" && live
	}
	bot = lichess.NewBot(lichess.Hooks{
		Emit: emit,
		Show: func(v game.ExternalView) {
			if bot.Watching() == v.ID && !playOnBoard() {
				mgr.ShowExternal(v)
			}
		},
		// A new game of your engine's takes the board only when the board
		// shows nothing of yours (nothing yet, or another of its games);
		// otherwise it joins the row of small boards, like a game watched.
		AutoWatch: func() bool {
			return mgr.FreeFor("bot") && !spectator.Active() && !tourney.Watching()
		},
		Save: func(text string) { saveToDatabase("lichess", text) },
	})
	spectator = lichess.NewSpectator(emit, func(v game.ExternalView) {
		if spectator.Active() && !playOnBoard() {
			mgr.ShowExternal(v)
		}
	})
	player = lichess.NewPlayer(lichess.PlayHooks{
		Emit: emit,
		Show: func(v game.ExternalView, takeOver bool) {
			if takeOver || mgr.ExternalID() == v.ID {
				mgr.ShowExternal(v)
			}
		},
		Save: func(text string) { saveToDatabase("lichess", text) },
	})
	// On the way out: stop the game and the analysis, then make sure no
	// engine process is left behind.
	defer uci.CloseAll(2 * time.Second)
	defer analyzer.Stop()
	defer mgr.Shutdown()
	spectator.Save = func(text string) { saveToDatabase("watched", text) }
	var tourneySave sync.Mutex
	tourney = tournament.New(tournament.Hooks{
		Emit: emit,
		Show: func(v game.ExternalView) {
			if tourney.Watching() && !playOnBoard() {
				mgr.ShowExternal(v)
			}
		},
		Info: func(in game.EngineInfo) {
			if tourney.Watching() {
				emit("engineInfo", in)
			}
		},
		Done: func() {
			if tourney.Watching() {
				mgr.FreezeExternal("Tournament ended")
			}
		},
		Save: func(path, text string) error {
			tourneySave.Lock()
			defer tourneySave.Unlock()
			return appendPGN(path, text)
		},
	})
	reviewer = review.New(emit)
	reviewer.UseCacheFile(os.Getenv("PONDER_REVIEW_CACHE")) // set by the app: its data folder
	epdRunner = epdtest.NewRunner(emit)
	binpackRunner = binpack.NewRunner(emit)
	defer binpackRunner.Stop()
	defer reviewer.Stop()
	defer epdRunner.Stop()
	defer tourney.Wait(5 * time.Second)
	defer tourney.Stop()
	mgr.OnFinish(func(text string) { saveToDatabase("local", text) })
	go watchCollection()
	// The network latency overlay: measured while a live Lichess game is on
	// the board.
	go lichess.Latency.Run(context.Background(), emit, func() (string, bool) {
		id, kind, live := mgr.ExternalKind()
		return id, live && (kind == "bot" || kind == "play" || kind == "spectate")
	})
	defer bot.Disconnect(false)
	defer spectator.Stop()
	defer player.Disconnect()

	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for in.Scan() {
		var req request
		if err := json.Unmarshal(in.Bytes(), &req); err != nil {
			continue
		}
		reply := func() {
			data, err := handle(mgr, req)
			ok := err == nil
			resp := message{ID: req.ID, OK: &ok, Data: data}
			if err != nil {
				resp.Error = err.Error()
			}
			send(resp)
		}
		// Lichess requests wait on the network; the rest are answered in order.
		if strings.HasPrefix(req.Cmd, "lichess") || strings.HasPrefix(req.Cmd, "puzzle") || req.Cmd == "bench" {
			go reply()
		} else {
			reply()
		}
	}
}

// The PGN file opened last. Requests are handled one at a time, so this
// needs no lock.
var collection struct {
	c    *pgn.Collection
	name string
	path string
}

// database is the PGN file finished games are added to, and which games.
var database struct {
	mu                      sync.Mutex
	path                    string
	local, lichess, watched bool
}

// saveToDatabase appends a finished game to the database file, if games
// of this kind ("local", "lichess", "watched") are kept.
func saveToDatabase(kind, text string) {
	database.mu.Lock()
	defer database.mu.Unlock()
	on := map[string]bool{"local": database.local, "lichess": database.lichess, "watched": database.watched}[kind]
	path := database.path
	if path == "" || !on {
		return
	}
	err := appendPGN(path, text)
	ev := map[string]any{"path": path, "name": filepath.Base(path), "kind": kind}
	if err != nil {
		ev["error"] = err.Error()
	}
	emit("databaseSaved", ev)
}

// appendPGN adds a game to the end of a PGN file, a blank line after the
// game before it.
func appendPGN(path, text string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	sep := ""
	if info, err := f.Stat(); err == nil && info.Size() > 0 {
		tail := make([]byte, 2)
		n := int64(len(tail))
		if info.Size() < n {
			n = info.Size()
		}
		if _, err := f.ReadAt(tail[:n], info.Size()-n); err == nil {
			switch {
			case n == 2 && string(tail) == "\n\n":
			case tail[n-1] == '\n':
				sep = "\n"
			default:
				sep = "\n\n"
			}
		}
	}
	text = strings.TrimRight(text, "\n") + "\n"
	_, err = f.WriteString(sep + text)
	return err
}

// setCollection makes c the open PGN file (nil: none), and notes how the
// file stands so that changes made to it from outside are noticed.
func setCollection(c *pgn.Collection, name, path string) {
	collection.c, collection.name, collection.path = c, name, path
	watched.mu.Lock()
	watched.path, watched.size, watched.mod = path, 0, time.Time{}
	if info, err := os.Stat(path); path != "" && err == nil {
		watched.size, watched.mod = info.Size(), info.ModTime()
	}
	watched.mu.Unlock()
}

// reopenCollection indexes the open file again, after it changed.
func reopenCollection() error {
	c, err := pgn.Open(collection.path, nil)
	if err != nil {
		return err
	}
	setCollection(c, collection.name, collection.path)
	return nil
}

// watched is the open PGN file as it was last seen. watchCollection tells
// the UI ("pgnChanged") when it changes: games were added by Ponder, or by
// another program.
var watched struct {
	mu   sync.Mutex
	path string
	size int64
	mod  time.Time
}

func watchCollection() {
	for range time.Tick(1500 * time.Millisecond) {
		watched.mu.Lock()
		path := watched.path
		changed := false
		if path != "" {
			if info, err := os.Stat(path); err == nil && (info.Size() != watched.size || !info.ModTime().Equal(watched.mod)) {
				watched.size, watched.mod = info.Size(), info.ModTime()
				changed = true
			}
		}
		watched.mu.Unlock()
		if changed {
			emit("pgnChanged", map[string]any{"path": path})
		}
	}
}

// errNotInFile says the game on the board has no entry in the open file.
var errNotInFile = fmt.Errorf("this game is not in the open PGN file")

// findGame is the entry of the open file that is the game on the board: the
// same players, start and moves. The newest such entry, looked for among
// the file's last games (a game played here is added at the end). -1: none.
func findGame(c *pgn.Collection, st game.State) int {
	if len(st.Moves) == 0 {
		return -1
	}
	for i := c.Len() - 1; i >= 0 && i >= c.Len()-200; i-- {
		if g, err := c.Read(i); err == nil && sameGame(g, st) {
			return i
		}
	}
	return -1
}

// sameGame says whether g is the game on the board: the same players,
// start and moves.
func sameGame(g pgn.Game, st game.State) bool {
	clean := func(san string) string { return strings.TrimRight(san, "+#!?") }
	name := func(side, fallback string) string {
		if p, ok := st.Players[side]; ok && p.Name != "" {
			return p.Name
		}
		return fallback
	}
	if len(g.Moves) != len(st.Moves) {
		return false
	}
	if g.Tag("White") != name("white", "White") || g.Tag("Black") != name("black", "Black") {
		return false
	}
	if fen := g.Tag("FEN"); (fen != "" && fen != st.StartFEN) || (fen == "" && st.StartFEN != chess.StartFEN) {
		return false
	}
	for k, m := range g.Moves {
		if clean(m) != clean(st.Moves[k].SAN) {
			return false
		}
	}
	return true
}

// loaded is the file the game on the board was opened from (its path), so
// that its annotations still go there once another file is open.
var loaded struct {
	game int
	path string
}

// annotateInFile writes the game on the board, annotated, over its entry
// in the PGN file at path, which is not the open one: entry st.Index while
// it is still that game, else the entry that is the same game.
func annotateInFile(path string, st game.State, text string) (int, error) {
	if samePath(path, database.path) {
		database.mu.Lock()
		defer database.mu.Unlock()
	}
	c, err := pgn.Open(path, nil)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return -1, errNotInFile
		}
		return -1, err
	}
	if st.Index >= 0 && st.Index < c.Len() {
		if g, err := c.Read(st.Index); err == nil && sameGame(g, st) {
			return annotateEntry(c, st, text, true)
		}
	}
	return annotateEntry(c, st, text, false)
}

// annotateEntry writes text (the game on the board, annotated) over its
// entry in c: entry st.Index for a game opened from c, else the entry that
// is the same game (its tags as written there are kept). It returns the
// entry's index.
func annotateEntry(c *pgn.Collection, st game.State, text string, fromFile bool) (int, error) {
	index := st.Index
	if !fromFile {
		index = findGame(c, st)
		if index < 0 {
			return -1, errNotInFile
		}
		raw, err := c.Raw(index)
		if err != nil {
			return -1, err
		}
		text = withTagsOf(raw, text)
	}
	if games, err := pgn.Parse(text); err != nil || len(games) != 1 {
		return -1, fmt.Errorf("the game could not be written with these annotations")
	}
	text += "\n" // the blank line before the next game
	return index, c.Rewrite(map[int]*string{index: &text})
}

// annotateInDatabase writes the game on the board, annotated, over its
// entry in the game database file, which need not be open; a game that is
// not there yet (opened from no file, or one of a kind not kept) is added
// to it. It returns the file's name and the entry's index.
func annotateInDatabase(st game.State, text string) (string, int, error) {
	database.mu.Lock()
	defer database.mu.Unlock()
	if database.path == "" {
		return "", -1, errNotInFile
	}
	name := filepath.Base(database.path)
	c, err := pgn.Open(database.path, nil)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", -1, err
	}
	if err == nil {
		index, err := annotateEntry(c, st, text, false)
		if !errors.Is(err, errNotInFile) {
			return name, index, err
		}
	}
	if games, err := pgn.Parse(text); err != nil || len(games) != 1 {
		return "", -1, fmt.Errorf("the game could not be written with these annotations")
	}
	if err := appendPGN(database.path, text); err != nil {
		return "", -1, err
	}
	index := 0
	if c, err := pgn.Open(database.path, nil); err == nil {
		index = c.Len() - 1
	}
	return name, index, nil
}

// withTagsOf is the game in text with the tag section of raw (the entry as
// it stands in the file) in place of its own.
func withTagsOf(raw, text string) string {
	var tags []string
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		t := strings.TrimSpace(line)
		if t == "" {
			if len(tags) > 0 {
				break
			}
			continue
		}
		if !strings.HasPrefix(t, "[") {
			break
		}
		tags = append(tags, t)
	}
	_, moves, found := strings.Cut(text, "\n\n")
	if !found || len(tags) == 0 {
		return text
	}
	return strings.Join(tags, "\n") + "\n\n" + moves
}

// changeCollection changes the open file with f, while no finished game is
// being added to it, then indexes it again.
func changeCollection(f func(c *pgn.Collection) error) error {
	if collection.c == nil {
		return fmt.Errorf("no PGN file is open")
	}
	database.mu.Lock()
	defer database.mu.Unlock()
	if collection.c.Changed() {
		// Games were added since it was read: work on the file as it is now.
		if err := reopenCollection(); err != nil {
			return err
		}
	}
	if err := f(collection.c); err != nil {
		return err
	}
	return reopenCollection()
}

func loadFromCollection(mgr *game.Manager, i int) error {
	g, err := collection.c.Read(i)
	if err != nil {
		return err
	}
	if err := mgr.LoadGame(g, collection.name, i); err != nil {
		return err
	}
	loaded.game, loaded.path = mgr.State().Game, collection.path
	return nil
}

// gameFENs are the positions the computer analysis searches in game i of
// the file, worked out once per game while the file stays the same.
var fensMemo struct {
	sync.Mutex
	of   *pgn.Collection
	fens map[int][]string
}

func gameFENs(c *pgn.Collection, i int) []string {
	fensMemo.Lock()
	if fensMemo.of != c {
		fensMemo.of, fensMemo.fens = c, map[int][]string{}
	}
	f, ok := fensMemo.fens[i]
	fensMemo.Unlock()
	if ok {
		return f
	}
	g, err := c.Read(i)
	if err != nil {
		return nil // e.g. the file changed: not kept, it may read later
	}
	if start, moves, err := g.Replay(); err == nil {
		f = review.SearchFENs(start, moves)
	}
	fensMemo.Lock()
	if fensMemo.of == c {
		fensMemo.fens[i] = f
	}
	fensMemo.Unlock()
	return f
}

// emit sends an event to the UI; set in main.
var emit func(event string, data any)

// analyzer runs the analysis engine, separate from any engine playing.
var analyzer *analysis.Analyzer

// bot plays games on Lichess.
var bot *lichess.Bot

// spectator follows another player's Lichess games, with no engine playing.
var spectator *lichess.Spectator

// player plays the person's own games on Lichess (Board API).
var player *lichess.Player

// playGame is the id of the person's live Lichess game on the board, or "".
func playGame(mgr *game.Manager) string {
	id, kind, live := mgr.ExternalKind()
	if kind == "play" && live {
		return id
	}
	return ""
}

// puzzleDB is the Lichess puzzle file opened for offline puzzles.
var puzzleDB struct {
	sync.Mutex
	db *puzzles.DB
}

// reviewer runs the computer analysis of finished games.
var reviewer *review.Reviewer

// epdRunner tests an engine on a set of positions (Win at Chess, an EPD file).
var epdRunner *epdtest.Runner
var binpackRunner *binpack.Runner

// tourney plays engine tournaments.
var tourney *tournament.Tournament

// stopWatching stops showing Lichess or tournament games when the board is
// wanted for something else.
func stopWatching(mgr *game.Manager) {
	bot.Unwatch()
	spectator.Stop()
	if tourney.Watching() {
		tourney.Watch(false)
		mgr.FreezeExternal("")
	}
}

func handle(mgr *game.Manager, req request) (any, error) {
	decode := func(v any) error {
		if len(req.Args) == 0 {
			return nil
		}
		return json.Unmarshal(req.Args, v)
	}
	switch req.Cmd {
	case "newGame":
		var cfg game.Config
		if err := decode(&cfg); err != nil {
			return nil, err
		}
		stopWatching(mgr)
		return nil, mgr.NewGame(cfg)
	case "move":
		var a struct{ UCI string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		if id := playGame(mgr); id != "" {
			return nil, player.Move(id, a.UCI)
		}
		return nil, mgr.Move(a.UCI)
	case "resign":
		var a struct{ Side string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		if id := playGame(mgr); id != "" {
			go player.Resign(id)
			return nil, nil
		}
		return nil, mgr.Resign(a.Side)
	case "draw":
		if id := playGame(mgr); id != "" {
			go player.Draw(id, true)
			return nil, nil
		}
		return nil, mgr.Draw()
	case "abort":
		if id := playGame(mgr); id != "" {
			go player.Abort(id)
			return nil, nil
		}
		mgr.Abort()
		return nil, nil
	case "replaceEngine":
		// Swap the engine playing a side of the game on the board, or
		// reload it: the new one takes over from the position reached.
		var a struct {
			Side   string
			Player game.PlayerConfig
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, mgr.ReplaceEngine(a.Side, a.Player)
	case "state":
		return mgr.State(), nil
	case "pgn":
		var a struct{ Annotations *game.Annotations }
		if err := decode(&a); err != nil {
			return nil, err
		}
		return mgr.AnnotatedPGN(a.Annotations)
	case "positionInfo":
		// Legal moves of any position, for exploring variations and puzzles.
		var a struct{ FEN string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		pos, err := chess.ParseFEN(a.FEN)
		if err != nil {
			return nil, err
		}
		legal := []string{}
		for _, m := range pos.LegalMoves() {
			legal = append(legal, m.UCI())
		}
		status := ""
		if len(legal) == 0 {
			status = "stalemate"
			if pos.InCheck() {
				status = "checkmate"
			}
		}
		return map[string]any{"fen": a.FEN, "legal": legal, "check": pos.InCheck(), "status": status}, nil
	case "applyMove":
		var a struct{ FEN, UCI string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		pos, err := chess.ParseFEN(a.FEN)
		if err != nil {
			return nil, err
		}
		mv, err := pos.ParseUCIMove(a.UCI)
		if err != nil {
			return nil, err
		}
		next := pos.Make(mv)
		out := map[string]any{"uci": mv.UCI(), "san": pos.SAN(mv), "fen": next.FEN()}
		if o, ok := openings.Lookup(&next); ok {
			out["opening"] = o.String()
		}
		return out, nil
	case "bookMoves":
		var a struct{ FEN string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		pos, err := chess.ParseFEN(a.FEN)
		if err != nil {
			return nil, err
		}
		moves := openings.Next(&pos)
		if moves == nil {
			moves = []openings.BookMove{}
		}
		return moves, nil
	case "pgnPosition":
		// The position at the end of a PGN game (a Lichess puzzle's game).
		var a struct{ PGN string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		games, err := pgn.Parse(a.PGN)
		if err != nil || len(games) == 0 {
			return nil, fmt.Errorf("could not read the game: %v", err)
		}
		g := games[0]
		fen := g.Tag("FEN")
		if fen == "" {
			fen = chess.StartFEN
		}
		pos, err := chess.ParseFEN(fen)
		if err != nil {
			return nil, err
		}
		last := ""
		for _, tok := range g.Moves {
			m, err := pgn.ParseMove(&pos, tok)
			if err != nil {
				return nil, fmt.Errorf("move %s: %v", tok, err)
			}
			last = m.UCI()
			pos = pos.Make(m)
		}
		return map[string]any{"fen": pos.FEN(), "lastMove": last, "plies": len(g.Moves)}, nil
	case "loadPgnText":
		// A game from elsewhere (an explorer game) shown on the board.
		var a struct{ PGN, Source string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		games, err := pgn.Parse(a.PGN)
		if err != nil || len(games) == 0 {
			return nil, fmt.Errorf("could not read the game: %v", err)
		}
		stopWatching(mgr)
		return nil, mgr.LoadGame(games[0], a.Source, 0)
	case "openPgn":
		// Index every game in the file and show the first one that loads.
		// Only headers and file positions are kept, so any size works;
		// games are read from the file when selected.
		// With List, the file is only listed: the board keeps what it shows.
		var a struct {
			Path string
			List bool
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		name := filepath.Base(a.Path)
		c, err := pgn.Open(a.Path, func(done, total int64) {
			emit("pgnProgress", map[string]any{"name": name, "done": done, "total": total})
		})
		if err != nil {
			return nil, fmt.Errorf("could not read %s: %w", name, err)
		}
		if c.Len() == 0 {
			return nil, fmt.Errorf("no games found in %s", name)
		}
		setCollection(c, name, a.Path)
		errs := map[int]string{}
		loaded := -1
		if a.List {
			return map[string]any{"name": name, "total": c.Len(), "index": loaded, "errors": errs}, nil
		}
		stopWatching(mgr)
		for i := 0; i < c.Len(); i++ {
			if err := loadFromCollection(mgr, i); err != nil {
				errs[i] = err.Error()
				continue
			}
			loaded = i
			break
		}
		return map[string]any{"name": name, "total": c.Len(), "index": loaded, "errors": errs}, nil
	case "listGames":
		// The rows for the Games list: games matching every word of the
		// filter and the search, sorted by a column, at most limit of them,
		// plus how many match in all.
		var a struct {
			Filter string
			Limit  int
			Query  pgn.Query
			Sort   string
			Desc   bool
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		if collection.c == nil {
			return map[string]any{"total": 0, "matched": 0, "games": []pgn.Entry{}}, nil
		}
		a.Query.Words = strings.Fields(a.Filter)
		matched, rows := collection.c.Search(a.Query, a.Sort, a.Desc, a.Limit)
		return map[string]any{"total": collection.c.Len(), "matched": matched, "games": rows}, nil
	case "gamesAnalysed":
		// Which of these games of the open file the computer analysis has
		// covered completely: index → the engine's name.
		var a struct{ Indices []int }
		if err := decode(&a); err != nil {
			return nil, err
		}
		out := map[int]string{}
		if collection.c == nil {
			return out, nil
		}
		for _, i := range a.Indices {
			if name := reviewer.AnalysedBy(gameFENs(collection.c, i)); name != "" {
				out[i] = name
			}
		}
		return out, nil
	case "selectGame":
		var a struct{ Index int }
		if err := decode(&a); err != nil {
			return nil, err
		}
		if collection.c == nil {
			return nil, fmt.Errorf("no PGN file is open")
		}
		stopWatching(mgr)
		return nil, loadFromCollection(mgr, a.Index)
	case "closePgn":
		setCollection(nil, "", "")
		return nil, nil
	case "refreshPgn":
		// Index the open file again (games were added to it), keeping the
		// game on the board.
		var a struct{ Path string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		if collection.c == nil || (a.Path != "" && !samePath(a.Path, collection.path)) {
			return map[string]any{"refreshed": false}, nil
		}
		if err := reopenCollection(); err != nil {
			return nil, err
		}
		return map[string]any{"refreshed": true, "total": collection.c.Len()}, nil
	case "pgnTags":
		// A game's tags, to change them.
		var a struct{ Index int }
		if err := decode(&a); err != nil {
			return nil, err
		}
		if collection.c == nil {
			return nil, fmt.Errorf("no PGN file is open")
		}
		g, err := collection.c.Read(a.Index)
		if err != nil {
			return nil, err
		}
		return map[string]any{"tags": g.Tags}, nil
	case "pgnEdit":
		// Change a game's tags in the file.
		var a struct {
			Index int
			Tags  []pgn.Tag
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		err := changeCollection(func(c *pgn.Collection) error {
			text, err := c.Raw(a.Index)
			if err != nil {
				return err
			}
			text, err = pgn.SetTags(text, a.Tags)
			if err != nil {
				return err
			}
			if games, err := pgn.Parse(text); err != nil || len(games) != 1 {
				return fmt.Errorf("the game could not be written with these values")
			}
			return c.Rewrite(map[int]*string{a.Index: &text})
		})
		if err != nil {
			return nil, err
		}
		return map[string]any{"total": collection.c.Len()}, nil
	case "pgnAnnotations":
		// The comments, glyphs and variations a game in the file came with.
		var a struct{ Index int }
		if err := decode(&a); err != nil {
			return nil, err
		}
		if collection.c == nil {
			return nil, fmt.Errorf("no PGN file is open")
		}
		text, err := collection.c.Raw(a.Index)
		if err != nil {
			return nil, err
		}
		return pgn.Annotations(text)
	case "pgnAnnotate":
		// Write the game on the board, with its annotations, over itself in
		// a PGN file: the file it was opened from, or, for a game played or
		// watched here, its entry in the open file, else in the game
		// database (where it was added when it ended), open or not.
		var a struct{ Annotations *game.Annotations }
		if err := decode(&a); err != nil {
			return nil, err
		}
		// A game in no file is added to the game database, so that its
		// annotations are always kept somewhere.
		st := mgr.State()
		fromFile := collection.c != nil && st.Loaded && st.Index >= 0 && st.Source == collection.name
		text, err := mgr.AnnotatedPGN(a.Annotations)
		if err != nil {
			return nil, err
		}
		// Opened from a file that is no longer the open one: that file.
		if st.Loaded && !fromFile && loaded.game == st.Game && loaded.path != "" {
			index, err := annotateInFile(loaded.path, st, text)
			if err == nil {
				return map[string]any{"file": filepath.Base(loaded.path), "index": index}, nil
			}
			if !errors.Is(err, errNotInFile) {
				return nil, err
			}
		}
		index := st.Index
		err = errNotInFile
		if collection.c != nil && (fromFile || !st.Loaded) {
			err = changeCollection(func(c *pgn.Collection) error {
				i, e := annotateEntry(c, st, text, fromFile)
				index = i
				return e
			})
			if err == nil {
				return map[string]any{"total": collection.c.Len(), "file": collection.name, "index": index}, nil
			}
		}
		if !errors.Is(err, errNotInFile) {
			return nil, err
		}
		// Not in the open file: its entry in the game database, or a new one.
		file, index, err := annotateInDatabase(st, text)
		if err != nil {
			return nil, err
		}
		if collection.c != nil && samePath(collection.path, database.path) {
			_ = reopenCollection()
		}
		return map[string]any{"file": file, "index": index, "database": true}, nil
	case "pgnDelete":
		// Take games out of the file.
		var a struct{ Indices []int }
		if err := decode(&a); err != nil {
			return nil, err
		}
		gone := map[int]bool{}
		edits := map[int]*string{}
		for _, i := range a.Indices {
			gone[i], edits[i] = true, nil
		}
		if len(edits) == 0 {
			return nil, fmt.Errorf("no game chosen")
		}
		err := changeCollection(func(c *pgn.Collection) error { return c.Rewrite(edits) })
		if err != nil {
			return nil, err
		}
		// The game on the board, if it is from this file, has moved up.
		mgr.Reindex(collection.name, func(old int) int {
			if gone[old] {
				return -1
			}
			n := old
			for i := range gone {
				if i < old {
					n--
				}
			}
			return n
		})
		return map[string]any{"total": collection.c.Len(), "deleted": len(edits)}, nil
	case "pgnImport":
		// Add every game of another PGN file to the open one.
		var a struct{ Path string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		if collection.c != nil && samePath(a.Path, collection.path) {
			return nil, fmt.Errorf("that is the file already open")
		}
		src, err := pgn.Open(a.Path, nil)
		if err != nil {
			return nil, fmt.Errorf("could not read %s: %w", filepath.Base(a.Path), err)
		}
		if src.Len() == 0 {
			return nil, fmt.Errorf("no games found in %s", filepath.Base(a.Path))
		}
		all := make([]int, src.Len())
		for i := range all {
			all[i] = i
		}
		err = changeCollection(func(c *pgn.Collection) error {
			var text strings.Builder
			if _, err := src.Export(&text, all); err != nil {
				return err
			}
			return appendPGN(c.Path, text.String())
		})
		if err != nil {
			return nil, err
		}
		return map[string]any{"total": collection.c.Len(), "imported": src.Len()}, nil
	case "pgnExport":
		// Write the games matching the filter and the search (all of them
		// without either), or the games chosen (Indices), to a new PGN file.
		var a struct {
			Path, Filter string
			Query        pgn.Query
			Indices      []int
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		if collection.c == nil {
			return nil, fmt.Errorf("no PGN file is open")
		}
		if samePath(a.Path, collection.path) {
			return nil, fmt.Errorf("choose another file: that is the one open")
		}
		a.Query.Words = strings.Fields(a.Filter)
		var indices []int
		if len(a.Indices) > 0 {
			// The chosen games, once each, in file order.
			seen := map[int]bool{}
			for _, i := range a.Indices {
				if i >= 0 && i < collection.c.Len() && !seen[i] {
					seen[i] = true
					indices = append(indices, i)
				}
			}
			sort.Ints(indices)
		} else {
			indices = collection.c.Select(a.Query)
		}
		if len(indices) == 0 {
			return nil, fmt.Errorf("no games to export")
		}
		f, err := os.Create(a.Path)
		if err != nil {
			return nil, err
		}
		w := bufio.NewWriter(f)
		n, err := collection.c.Export(w, indices)
		if err == nil {
			err = w.Flush()
		}
		if cerr := f.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return nil, err
		}
		return map[string]any{"exported": n, "name": filepath.Base(a.Path)}, nil
	case "setDatabase":
		var a struct {
			Path                    string
			Local, Lichess, Watched bool
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		database.mu.Lock()
		database.path, database.local, database.lichess, database.watched = a.Path, a.Local, a.Lichess, a.Watched
		database.mu.Unlock()
		return nil, nil
	case "analysisStart":
		var cfg analysis.Config
		if err := decode(&cfg); err != nil {
			return nil, err
		}
		return nil, analyzer.Start(cfg)
	case "analysisPosition":
		var a struct{ FEN string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, analyzer.SetPosition(a.FEN)
	case "analysisStop":
		analyzer.Stop()
		return nil, nil
	case "lichessStatus":
		return bot.Status(), nil
	case "lichessConnect":
		var cfg lichess.Config
		if err := decode(&cfg); err != nil {
			return nil, err
		}
		player.SetChallengeTimeout(cfg.ChallengeTimeout)
		return bot.Connect(cfg)
	case "lichessConfigure":
		var a struct {
			Engine   lichess.EngineConfig
			Policy   lichess.Policy
			Greeting lichess.Greeting
			Ponder   bool
			Draw     lichess.DrawOffer
			// Seconds a challenge sent waits for an answer (0: for ever),
			// for the engine's account and the person's own.
			ChallengeTimeout int
			// Join the tournaments the bot may play in.
			Tournaments bool
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		bot.Configure(a.Engine, a.Policy, a.Greeting, a.Ponder, a.Draw)
		bot.SetChallengeTimeout(a.ChallengeTimeout)
		bot.SetTournaments(a.Tournaments)
		player.SetChallengeTimeout(a.ChallengeTimeout)
		return nil, nil
	case "engineOptions":
		// An engine's options were saved: the running copies of it take
		// them now (between searches), in the game on the board and in the
		// Lichess bot's games.
		var a struct {
			Path    string
			Args    []string
			Options map[string]string
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		if a.Args == nil {
			a.Args = []string{}
		}
		n := mgr.UpdateEngineOptions(a.Path, a.Args, a.Options)
		if bot != nil {
			n += bot.UpdateEngineOptions(a.Path, a.Args, a.Options)
		}
		return map[string]int{"engines": n}, nil
	case "engineViz":
		// The engine window's visualizer was shown or hidden: engines that
		// can describe their search in detail (Esper's Telemetry option) are
		// asked to from their next search on, in the game on the board and
		// in the Lichess game shown.
		var a struct{ On bool }
		if err := decode(&a); err != nil {
			return nil, err
		}
		uci.SetTelemetryWanted(a.On)
		return nil, nil
	case "lichessDisconnect":
		var a struct{ Resign bool }
		if err := decode(&a); err != nil {
			return nil, err
		}
		bot.Disconnect(a.Resign)
		if !spectator.Active() {
			mgr.FreezeExternal("Disconnected from Lichess")
		}
		return nil, nil
	case "lichessUpgrade":
		return bot.UpgradeToBot()
	case "lichessAccept", "lichessDecline", "lichessCancel", "lichessDismiss", "lichessResign", "lichessAbort", "lichessWatch":
		var a struct{ ID, Reason string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		switch req.Cmd {
		case "lichessAccept":
			return nil, bot.Accept(a.ID)
		case "lichessDecline":
			return nil, bot.Decline(a.ID, a.Reason)
		case "lichessCancel":
			return nil, bot.Cancel(a.ID)
		case "lichessDismiss":
			bot.Dismiss(a.ID)
			return nil, nil
		case "lichessResign":
			if player.Has(a.ID) {
				return nil, player.Resign(a.ID)
			}
			return nil, bot.Resign(a.ID)
		case "lichessAbort":
			if player.Has(a.ID) {
				return nil, player.Abort(a.ID)
			}
			return nil, bot.Abort(a.ID)
		default:
			spectator.Stop()
			return nil, bot.Watch(a.ID)
		}
	case "lichessDraw":
		// Answer a draw offer in one of the engine's games.
		var a struct {
			ID  string
			Yes bool
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, bot.Draw(a.ID, a.Yes)
	case "lichessReloadEngine":
		var a struct {
			ID     string
			Engine *lichess.EngineConfig
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, bot.ReloadEngine(a.ID, a.Engine)
	case "lichessTournamentJoin", "lichessTournamentLeave":
		var a struct{ ID string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		if req.Cmd == "lichessTournamentJoin" {
			return nil, bot.JoinTournament(a.ID)
		}
		return nil, bot.LeaveTournament(a.ID)
	case "netLatencyConfig":
		var a struct {
			On       bool
			Interval int
			BaseURL  string
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		lichess.Latency.Configure(a.On, a.Interval, a.BaseURL)
		return nil, nil
	case "lichessTournamentsRefresh":
		bot.RefreshTournaments()
		return nil, nil
	case "lichessPlay":
		var a struct{ ID string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, bot.Play(a.ID)
	case "lichessAcctConnect":
		var a struct {
			BaseURL, Token   string
			ChallengeTimeout int
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		player.SetChallengeTimeout(a.ChallengeTimeout)
		return player.Connect(a.BaseURL, a.Token)
	case "lichessAcctDisconnect":
		player.Disconnect()
		if id, kind, _ := mgr.ExternalKind(); kind == "play" && id != "" {
			mgr.FreezeExternal("Signed out of Lichess")
		}
		return nil, nil
	case "lichessAcctStatus":
		return player.Status(), nil
	case "lichessAcctSeek":
		var a lichess.LobbySeek
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, player.Seek(a)
	case "lichessAcctSeekStop":
		player.StopSeek()
		return nil, nil
	case "lichessAcctHome":
		// The Lichess home: profile, ongoing games, players followed, lobby.
		return player.Home()
	case "lichessAcctResume":
		var a struct{ ID string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, player.Resume(a.ID)
	case "lichessAcctChallenge":
		var a lichess.ChallengeParams
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, player.Challenge(a)
	case "lichessAcctAccept", "lichessAcctDecline", "lichessAcctCancel", "lichessAcctDismiss", "lichessAcctShow", "lichessAcctResign", "lichessAcctAbort", "lichessAcctDraw", "lichessAcctTakeback":
		var a struct {
			ID     string
			Yes    bool
			Reason string
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		switch req.Cmd {
		case "lichessAcctAccept":
			return nil, player.Accept(a.ID)
		case "lichessAcctDecline":
			return nil, player.Decline(a.ID, a.Reason)
		case "lichessAcctCancel":
			return nil, player.Cancel(a.ID)
		case "lichessAcctDismiss":
			player.Dismiss(a.ID)
			return nil, nil
		case "lichessAcctShow":
			return nil, player.Show(a.ID)
		case "lichessAcctResign":
			return nil, player.Resign(a.ID)
		case "lichessAcctAbort":
			return nil, player.Abort(a.ID)
		case "lichessAcctDraw":
			return nil, player.Draw(a.ID, a.Yes)
		default:
			return nil, player.Takeback(a.ID, a.Yes)
		}
	case "lichessAutoAccept":
		var a struct{ On bool }
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, bot.SetAutoAccept(a.On)
	case "puzzleFileOpen":
		var a struct{ Path string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		db, err := puzzles.Open(a.Path, func(done, total int64) {
			emit("puzzleFileProgress", map[string]int64{"done": done, "total": total})
		})
		if err != nil {
			return nil, err
		}
		puzzleDB.Lock()
		if puzzleDB.db != nil {
			puzzleDB.db.Close()
		}
		puzzleDB.db = db
		puzzleDB.Unlock()
		return map[string]any{"path": db.Path(), "count": db.Len()}, nil
	case "puzzleRandom":
		var a struct {
			Min, Max int
			Theme    string
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		puzzleDB.Lock()
		db := puzzleDB.db
		puzzleDB.Unlock()
		if db == nil {
			return nil, fmt.Errorf("open a puzzle file first")
		}
		return db.Random(a.Min, a.Max, a.Theme)
	case "takeback":
		if id := playGame(mgr); id != "" {
			go player.Takeback(id, true)
			return nil, nil
		}
		return nil, mgr.Takeback()
	case "reviewStart":
		var r review.Request
		if err := decode(&r); err != nil {
			return nil, err
		}
		return nil, reviewer.Start(r)
	case "reviewRestore":
		// A game's computer analysis again, with no engine: from the
		// positions analysed here, else from its PGN's evaluations.
		var r review.Restore
		if err := decode(&r); err != nil {
			return nil, err
		}
		return reviewer.Restore(r)
	case "reviewStop":
		// Says which run it stopped, "" if none was running: the app then
		// ends the run on its side by itself.
		key := reviewer.Running()
		reviewer.Stop()
		return map[string]any{"running": key}, nil
	case "epdTestStart":
		var r epdtest.Request
		if err := decode(&r); err != nil {
			return nil, err
		}
		return nil, epdRunner.Start(r)
	case "epdTestStop":
		epdRunner.Stop()
		return nil, nil
	case "binpackStart":
		// Convert a PGN file into a Stockfish .binpack in the background;
		// "binpack" events report the progress.
		var r binpack.Request
		if err := decode(&r); err != nil {
			return nil, err
		}
		return nil, binpackRunner.Start(r)
	case "binpackStop":
		binpackRunner.Stop()
		return nil, nil
	case "tournamentStart":
		var c tournament.Config
		if err := decode(&c); err != nil {
			return nil, err
		}
		return nil, tourney.Start(c)
	case "tournamentStop":
		tourney.Stop()
		return nil, nil
	case "tournamentPause":
		return nil, tourney.Pause()
	case "tournamentResume":
		return nil, tourney.Resume()
	case "tournamentStatus":
		return tourney.Status(), nil
	case "tournamentReport":
		return tourney.Report()
	case "tournamentWatch":
		var a struct{ On bool }
		if err := decode(&a); err != nil {
			return nil, err
		}
		if a.On {
			bot.Unwatch()
			spectator.Stop()
		} else if tourney.Watching() {
			mgr.FreezeExternal("")
		}
		tourney.Watch(a.On)
		return nil, nil
	case "tournamentGame":
		// Show a finished game from the list on the board.
		var a struct{ Number int }
		if err := decode(&a); err != nil {
			return nil, err
		}
		text, err := tourney.GamePGN(a.Number)
		if err != nil {
			return nil, err
		}
		games, err := pgn.Parse(text)
		if err != nil || len(games) != 1 {
			return nil, fmt.Errorf("could not read the game: %v", err)
		}
		stopWatching(mgr)
		return nil, mgr.LoadGame(games[0], "Tournament", a.Number-1)
	case "lichessSeek":
		var p lichess.SeekParams
		if err := decode(&p); err != nil {
			return nil, err
		}
		return nil, bot.StartSeek(p)
	case "lichessSeekUpdate":
		// New settings for the search that is running (Auto challenge):
		// running tells whether there was one to change.
		var p lichess.SeekParams
		if err := decode(&p); err != nil {
			return nil, err
		}
		running, err := bot.UpdateSeek(p)
		return map[string]any{"running": running}, err
	case "lichessSeekStop":
		bot.StopSeek()
		return nil, nil
	case "lichessChallenge":
		var p lichess.ChallengeParams
		if err := decode(&p); err != nil {
			return nil, err
		}
		return nil, bot.Challenge(p)
	case "lichessBots":
		// Works without connecting: the list is public.
		var a struct {
			BaseURL string
			Max     int // how many (Lichess allows up to 512); default 100
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		if a.Max <= 0 {
			a.Max = 100
		}
		if bot.Status().State == "connected" && a.Max == 100 {
			return bot.OnlineBots()
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		return lichess.NewClient(a.BaseURL, "").OnlineBots(ctx, min(a.Max, 512))
	case "lichessPlayers":
		// Profiles, rating histories, statistics at one speed, and the
		// crosstable; a token helps (rating histories are public, but only
		// cached for unauthenticated requests).
		var a struct {
			BaseURL string
			Token   string
			Users   []string
			Perf    string
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		return lichess.NewClient(a.BaseURL, a.Token).Players(ctx, a.Users, a.Perf), nil
	case "lichessFlags":
		// Players' country flags, from their public profiles.
		var a struct {
			BaseURL string
			IDs     []string
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		return lichess.NewClient(a.BaseURL, "").Flags(ctx, a.IDs)
	case "lichessUsersStatus":
		// Online, playing, and the game being played; public.
		var a struct {
			BaseURL string
			IDs     []string
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		return lichess.NewClient(a.BaseURL, "").UsersStatus(ctx, a.IDs)
	case "lichessSpectate":
		var a struct{ BaseURL, Username string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		bot.Unwatch()
		return nil, spectator.Start(a.BaseURL, a.Username)
	case "lichessTV":
		// A Lichess TV channel, on the board.
		var a struct{ BaseURL, Channel string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		bot.Unwatch()
		return nil, spectator.StartTV(a.BaseURL, a.Channel)
	case "lichessTVNow":
		// What each TV channel is showing.
		var a struct{ BaseURL string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return lichess.NewClient(a.BaseURL, "").TVNow(ctx)
	case "lichessSpectateStop":
		if spectator.Active() {
			spectator.Stop()
			mgr.FreezeExternal("Stopped watching")
		}
		return nil, nil
	case "lichessSpectateShow":
		// Another of the watched player's games, onto the board.
		var a struct{ ID string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, spectator.Show(a.ID)
	case "lichessSpectateStatus":
		return spectator.Status(), nil
	case "lichessChat":
		var a struct{ ID string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		if v, ok := player.Chat(a.ID); ok {
			return v, nil
		}
		if v, ok := bot.Chat(a.ID); ok {
			return v, nil
		}
		return nil, nil // not a game whose chat Lichess gives us
	case "lichessChatSend":
		var a struct{ ID, Room, Text string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		if player.Has(a.ID) {
			return nil, player.Say(a.ID, a.Room, a.Text)
		}
		return nil, bot.Say(a.ID, a.Room, a.Text)
	case "lichessBotCrosstable":
		// Your bot's record against an opponent, for its chat messages.
		var a struct{ Opponent string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		return bot.Crosstable(a.Opponent)
	case "lichessEngineChat":
		// Engine chat is on or off: on, the AI greets in the engine's games,
		// in place of the hello messages.
		var a struct{ On bool }
		if err := decode(&a); err != nil {
			return nil, err
		}
		bot.SetAIGreeting(a.On)
		return nil, nil
	case "lichessBotHello":
		// The hello messages after all: the AI greeting could not be written.
		var a struct{ ID string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, bot.Hello(a.ID)
	case "lichessBotRemark":
		// The engine's chat message in one of its games, to its opponent
		// and to the spectators.
		var a struct{ ID, Text string }
		if err := decode(&a); err != nil {
			return nil, err
		}
		return nil, bot.Remark(a.ID, a.Text)
	case "probe":
		var a struct {
			Path string
			Args []string
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		e, err := uci.Probe(a.Path, a.Args)
		if err != nil {
			return nil, err
		}
		return map[string]any{"name": e.Name, "author": e.Author, "options": e.Options}, nil
	case "bench":
		var a struct {
			Path     string
			Args     []string
			Options  map[string]string
			MoveTime int
			Fens     []string
		}
		if err := decode(&a); err != nil {
			return nil, err
		}
		return benchEngine(a.Path, a.Args, a.Options, a.MoveTime, a.Fens)
	}
	return nil, fmt.Errorf("unknown command %q", req.Cmd)
}

// benchPos is one position of a benchmark: what the engine reached in it.
type benchPos struct {
	Fen      string `json:"fen"`
	Depth    int    `json:"depth"`
	SelDepth int    `json:"seldepth"`
	Nodes    int64  `json:"nodes"`
	NPS      int64  `json:"nps"`
	TimeMs   int64  `json:"timeMs"`
	CP       int    `json:"cp"`
	IsMate   bool   `json:"isMate"`
	Mate     int    `json:"mate"`
	Best     string `json:"best"`
}

// benchEngine searches each position for movetime milliseconds with the
// engine's own options (one line, no pondering) and reports its speed and
// depth: a quick way to compare engines, variants and settings on this
// computer.
func benchEngine(path string, args []string, opts map[string]string, movetime int, fens []string) (map[string]any, error) {
	if path == "" {
		return nil, errors.New("no engine path given")
	}
	movetime = max(100, min(movetime, 30000))
	if len(fens) == 0 {
		fens = []string{"startpos"}
	}
	if len(fens) > 8 {
		fens = fens[:8]
	}
	var mu sync.Mutex
	var last uci.Info
	best := make(chan string, 1)
	e, err := uci.Start(path, args, uci.Handlers{
		OnInfo: func(i uci.Info) {
			if i.MultiPV > 1 {
				return
			}
			mu.Lock()
			defer mu.Unlock()
			if i.Depth > 0 && i.HasScore {
				last = i
			} else if i.Nodes > 0 {
				last.Nodes, last.NPS, last.TimeMs = i.Nodes, i.NPS, i.TimeMs
			}
		},
		OnBestMove: func(m string) {
			select {
			case best <- m:
			default:
			}
		},
	})
	if err != nil {
		return nil, err
	}
	defer e.Quit()
	if err := e.ApplyOptions(opts, "MultiPV", "Ponder"); err != nil {
		return nil, err
	}
	out := make([]benchPos, 0, len(fens))
	var nodes, ms int64
	for _, fen := range fens {
		if err := e.NewGame(); err != nil {
			return nil, err
		}
		mu.Lock()
		last = uci.Info{}
		mu.Unlock()
		pos := "position startpos"
		if fen != "" && fen != "startpos" {
			pos = "position fen " + fen
		}
		start := time.Now()
		e.Go(pos, fmt.Sprintf("go movetime %d", movetime))
		var mv string
		select {
		case mv = <-best:
		case <-e.Done():
			return nil, errors.New("the engine stopped during the benchmark")
		case <-time.After(time.Duration(movetime)*time.Millisecond + 10*time.Second):
			e.Stop()
			select {
			case mv = <-best:
			case <-time.After(3 * time.Second):
				return nil, errors.New("the engine did not answer in time")
			}
		}
		elapsed := time.Since(start).Milliseconds()
		mu.Lock()
		i := last
		mu.Unlock()
		t := i.TimeMs
		if t <= 0 {
			t = elapsed
		}
		nps := i.NPS
		if nps <= 0 && t > 0 {
			nps = i.Nodes * 1000 / t
		}
		out = append(out, benchPos{Fen: fen, Depth: i.Depth, SelDepth: i.SelDepth, Nodes: i.Nodes, NPS: nps, TimeMs: t,
			CP: i.ScoreCP, IsMate: i.IsMate, Mate: i.Mate, Best: mv})
		nodes += i.Nodes
		ms += t
	}
	var nps int64
	if ms > 0 {
		nps = nodes * 1000 / ms
	}
	return map[string]any{"name": e.Name, "author": e.Author, "positions": out, "nodes": nodes, "timeMs": ms, "nps": nps, "movetime": movetime}, nil
}

func samePath(a, b string) bool {
	ca, err1 := filepath.Abs(a)
	cb, err2 := filepath.Abs(b)
	return err1 == nil && err2 == nil && filepath.Clean(ca) == filepath.Clean(cb)
}
