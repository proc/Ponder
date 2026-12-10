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
				"clock": map[string]int{"limit": 300, "increment": 3}, "startsAt": time.Now().Add(time.Hour).Format(time.RFC3339)},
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

	// Turned off, the bot leaves them.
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
	if s := h.bot.Status(); s.JoinTournaments || len(s.Tournaments) != 0 {
		t.Errorf("after turning off: %+v %+v", s.JoinTournaments, s.Tournaments)
	}
}

// Off, the bot joins nothing.
func TestTournamentsOff(t *testing.T) {
	h := newHarness(t, Policy{MaxGames: 1})
	h.fake.Arenas = []map[string]any{arena("botarena", 20, true, 180)}
	h.connect()
	time.Sleep(500 * time.Millisecond)
	if n := h.fake.JoinCount("botarena"); n != 0 {
		t.Errorf("joined %d times while off", n)
	}
	h.bot.SetTournaments(true)
	h.waitFor("the arena to be joined", func(s Status) bool { return len(s.Tournaments) == 1 && s.Tournaments[0].Joined })
}
