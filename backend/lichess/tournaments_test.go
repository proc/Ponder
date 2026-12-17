package lichess

import (
	"testing"
	"time"
)

func arena(id string, status int, bots bool, limit int) map[string]any {
	now, inc := time.Now(), 2
	if limit < 30 {
		inc = 0
	}
	return map[string]any{"id": id, "fullName": id + " Arena", "system": "arena", "status": status, "botsAllowed": bots,
		"clock": map[string]int{"limit": limit, "increment": inc}, "variant": map[string]string{"key": "standard"},
		"startsAt": now.Add(-time.Minute).UnixMilli(), "finishesAt": now.Add(time.Hour).UnixMilli()}
}

// The bot joins the tournaments that allow bots and that its engine can
// play, plays the games Lichess pairs it in, and leaves on disconnect.
func TestJoinTournaments(t *testing.T) {
	h := newHarness(t, Policy{MaxGames: 2})
	h.cfg.Tournaments = true
	h.fake.PairOnJoin = true
	h.fake.Arenas = []map[string]any{
		arena("official", 20, false, 180), // no bots
		arena("botarena", 20, true, 180),
		arena("ultra", 10, true, 15), // UltraBullet: bots may not play it
		arena("finished", 30, true, 180),
	}
	h.fake.Teams = map[string][]map[string]any{
		"botclub": {
			{"id": "swiss1", "name": "Bot Swiss", "system": "swiss", "status": "created", "variant": "standard",
				"clock": map[string]int{"limit": 300, "increment": 3}, "startsAt": time.Now().Add(30 * time.Minute).Format(time.RFC3339)},
			{"id": "swiss2", "name": "Crazy Swiss", "system": "swiss", "status": "created", "variant": "crazyhouse",
				"clock": map[string]int{"limit": 300, "increment": 3}},
			{"id": "refuser", "name": "Strict Swiss", "system": "swiss", "status": "started", "variant": "standard",
				"clock": map[string]int{"limit": 300, "increment": 3}},
		},
	}
	h.fake.RefuseJoin = map[string]string{"refuser": "Not enough rated games"}
	h.connect()

	s := h.waitFor("the tournaments to be joined", func(s Status) bool {
		joined := 0
		for _, tv := range s.Tournaments {
			if tv.Joined {
				joined++
			}
		}
		return joined == 2 && len(s.Tournaments) == 3
	})
	if !s.JoinTournaments {
		t.Error("status does not say tournaments are joined")
	}
	if len(s.Tournaments) != 3 {
		t.Fatalf("listed %+v", s.Tournaments)
	}
	for _, tv := range s.Tournaments {
		switch tv.ID {
		case "botarena", "swiss1":
			if !tv.Joined {
				t.Errorf("%s not joined", tv.ID)
			}
		case "refuser":
			if tv.Joined || tv.Error != "Not enough rated games" {
				t.Errorf("refuser: %+v", tv)
			}
		default:
			t.Errorf("unexpected tournament %+v", tv)
		}
	}
	for _, id := range []string{"official", "ultra", "finished", "swiss2"} {
		if n := h.fake.JoinCount(id); n != 0 {
			t.Errorf("joined %s %d times", id, n)
		}
	}

	// The games Lichess pairs the bot in are played by the engine.
	h.waitFor("the tournament games to be played", func(s Status) bool {
		played := 0
		for _, g := range s.Games {
			if g.Playing && g.Moves > 1 {
				played++
			}
		}
		return played == 2
	})

	// Turned off, the bot leaves the tournaments it joined by itself, and
	// still lists them.
	h.bot.SetTournaments(false)
	deadline := time.Now().Add(5 * time.Second)
	for !(h.fake.WasWithdrawn("botarena") && h.fake.WasWithdrawn("swiss1")) {
		if time.Now().After(deadline) {
			t.Fatal("the bot did not withdraw when joining was turned off")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if h.fake.WasWithdrawn("refuser") {
		t.Error("withdrew from a tournament it never joined")
	}
	s = h.waitFor("nothing joined", func(s Status) bool {
		for _, tv := range s.Tournaments {
			if tv.Joined {
				return false
			}
		}
		return !s.JoinTournaments && len(s.Tournaments) == 3
	})
}

// Tournaments that start far ahead are listed but not joined yet (teams
// list theirs days ahead, and joining them all would run into Lichess's
// rate limits); one the bot is in already is listed as joined, so it can
// be left.
func TestFarTournamentsWait(t *testing.T) {
	h := newHarness(t, Policy{MaxGames: 1})
	h.cfg.Tournaments = true
	later := time.Now().Add(24 * time.Hour)
	farArena := func(id string) map[string]any {
		a := arena(id, 10, true, 180)
		a["startsAt"], a["finishesAt"] = later.UnixMilli(), later.Add(time.Hour).UnixMilli()
		return a
	}
	soon := arena("soonArena", 10, true, 180)
	soon["startsAt"] = time.Now().Add(20 * time.Minute).UnixMilli()
	h.fake.Teams = map[string][]map[string]any{
		"botclub": {
			farArena("farArena"), farArena("farIn"), soon,
			{"id": "farSwiss", "name": "Far Swiss", "system": "swiss", "status": "created", "variant": "standard",
				"clock": map[string]int{"limit": 300, "increment": 3}, "startsAt": later.Format(time.RFC3339)},
		},
	}
	h.fake.JoinedElsewhere = map[string]bool{"farIn": true}
	h.connect()

	s := h.waitFor("the tournaments to be listed", func(s Status) bool {
		return joined(s, "soonArena") && len(s.Tournaments) == 4
	})
	for _, id := range []string{"farArena", "farIn", "farSwiss"} {
		if n := h.fake.JoinCount(id); n != 0 {
			t.Errorf("joined %s %d times", id, n)
		}
	}
	for _, tv := range s.Tournaments {
		if want := tv.ID == "soonArena" || tv.ID == "farIn"; tv.Joined != want {
			t.Errorf("%s: joined %v, want %v", tv.ID, tv.Joined, want)
		}
	}
	if err := h.bot.LeaveTournament("farIn"); err != nil || !h.fake.WasWithdrawn("farIn") {
		t.Errorf("could not leave farIn: %v", err)
	}
}

// Disconnecting leaves started tournaments and Swiss ones, which would
// pair the bot while it is away, but keeps Arenas not started yet: joining
// them again would count toward Lichess's limit on joins.
func TestDisconnectKeepsUpcomingArenas(t *testing.T) {
	h := newHarness(t, Policy{MaxGames: 1})
	h.cfg.Tournaments = true
	upcoming := arena("upcoming", 10, true, 180)
	upcoming["startsAt"] = time.Now().Add(time.Hour).UnixMilli()
	h.fake.Arenas = []map[string]any{upcoming, arena("running", 20, true, 180)}
	h.fake.Teams = map[string][]map[string]any{
		"botclub": {{"id": "swissA", "name": "Swiss A", "system": "swiss", "status": "created", "variant": "standard",
			"clock": map[string]int{"limit": 300, "increment": 3}}},
	}
	h.connect()
	h.waitFor("all three joined", func(s Status) bool {
		return joined(s, "upcoming") && joined(s, "running") && joined(s, "swissA")
	})
	h.bot.Disconnect(false)
	if !h.fake.WasWithdrawn("running") || !h.fake.WasWithdrawn("swissA") {
		t.Error("did not leave the started Arena and the Swiss")
	}
	if h.fake.WasWithdrawn("upcoming") {
		t.Error("left the Arena that has not started")
	}

	// Connecting again finds it joined, without joining it again.
	h.connect()
	h.waitFor("the upcoming Arena listed as joined", func(s Status) bool { return joined(s, "upcoming") })
	if n := h.fake.JoinCount("upcoming"); n != 1 {
		t.Errorf("joined the upcoming Arena %d times", n)
	}
}

func joined(s Status, id string) bool {
	for _, tv := range s.Tournaments {
		if tv.ID == id {
			return tv.Joined
		}
	}
	return false
}

// Off, the bot lists tournaments but joins none by itself; one joined by
// hand and then left is not joined again by itself, and one joined by hand
// stays when joining by itself is turned off.
func TestTournamentsByHand(t *testing.T) {
	h := newHarness(t, Policy{MaxGames: 1})
	h.fake.Arenas = []map[string]any{arena("a1", 10, true, 180), arena("a2", 10, true, 300)}
	h.connect()
	h.waitFor("the arenas to be listed", func(s Status) bool { return len(s.Tournaments) == 2 })
	time.Sleep(300 * time.Millisecond)
	if n := h.fake.JoinCount("a1") + h.fake.JoinCount("a2"); n != 0 {
		t.Fatalf("joined %d times while off", n)
	}

	if err := h.bot.JoinTournament("a1"); err != nil {
		t.Fatal(err)
	}
	if !joined(h.bot.Status(), "a1") {
		t.Fatal("a1 not joined by hand")
	}
	if err := h.bot.LeaveTournament("a1"); err != nil {
		t.Fatal(err)
	}
	if s := h.bot.Status(); joined(s, "a1") || !h.fake.WasWithdrawn("a1") {
		t.Fatal("a1 not left")
	}
	if err := h.bot.JoinTournament("a2"); err != nil {
		t.Fatal(err)
	}

	// On: a1 (left by hand) is not joined again.
	h.bot.SetTournaments(true)
	time.Sleep(500 * time.Millisecond)
	h.bot.RefreshTournaments()
	time.Sleep(500 * time.Millisecond)
	if n := h.fake.JoinCount("a1"); n != 1 {
		t.Errorf("a1 joined %d times; want only the join by hand", n)
	}
	// Off: a2, joined by hand, stays.
	h.bot.SetTournaments(false)
	time.Sleep(300 * time.Millisecond)
	if h.fake.WasWithdrawn("a2") || !joined(h.bot.Status(), "a2") {
		t.Error("left a tournament joined by hand when joining by itself was turned off")
	}
	if err := h.bot.JoinTournament("nope"); err == nil {
		t.Error("joined a tournament that is not listed")
	}
}

// Turned on while connected, the bot joins at once.
func TestTournamentsOff(t *testing.T) {
	h := newHarness(t, Policy{MaxGames: 1})
	h.fake.Arenas = []map[string]any{arena("botarena", 20, true, 180)}
	h.connect()
	h.waitFor("the arena to be listed", func(s Status) bool { return len(s.Tournaments) == 1 })
	if n := h.fake.JoinCount("botarena"); n != 0 {
		t.Errorf("joined %d times while off", n)
	}
	h.bot.SetTournaments(true)
	h.waitFor("the arena to be joined", func(s Status) bool { return joined(s, "botarena") })
}

// Lichess's lists of Arenas leave botsAllowed out, so each Arena is read
// once to learn it. One the bot joined on the website is listed as joined
// and asked to pair the bot, without joining it again by hand.
func TestTeamArenaJoinedElsewhere(t *testing.T) {
	h := newHarness(t, Policy{MaxGames: 1})
	h.fake.Arenas = []map[string]any{arena("official", 20, false, 180)}
	h.fake.Teams = map[string][]map[string]any{"daily-bots": {arena("daily", 20, true, 240)}}
	h.fake.JoinedElsewhere = map[string]bool{"daily": true}
	h.connect()
	s := h.waitFor("the team arena to be listed as joined", func(s Status) bool { return joined(s, "daily") })
	if len(s.Tournaments) != 1 || s.Tournaments[0].Team != "daily-bots" {
		t.Fatalf("listed %+v", s.Tournaments)
	}
	// Started and joined: the bot asks to be paired.
	deadline := time.Now().Add(5 * time.Second)
	for h.fake.JoinCount("daily") == 0 {
		if time.Now().After(deadline) {
			t.Fatal("the bot did not ask to be paired in the arena it is in")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if n := h.fake.JoinCount("official"); n != 0 {
		t.Errorf("joined an arena closed to bots %d times", n)
	}
	// Read once each, not at every scan.
	h.bot.RefreshTournaments()
	time.Sleep(500 * time.Millisecond)
	for _, id := range []string{"daily", "official"} {
		if n := h.fake.ArenaReadCount(id); n != 1 {
			t.Errorf("%s read %d times", id, n)
		}
	}
}

// A game of a tournament the bot is in but that is not listed (joined on
// the website, before a scan finds it) is played, with joining by itself
// off.
func TestUnlistedTournamentGamePlayed(t *testing.T) {
	h := newHarness(t, Policy{MaxGames: 1})
	h.connect()
	time.Sleep(200 * time.Millisecond) // past taking over the games already going
	h.fake.StartTourneyGame("arena", "unlisted")
	h.waitFor("the tournament game to be played", func(s Status) bool {
		for _, g := range s.Games {
			if g.Playing && g.Moves > 1 {
				return true
			}
		}
		return false
	})
}
