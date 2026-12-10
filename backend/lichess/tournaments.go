package lichess

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
)

// Joining tournaments: while Config.Tournaments is on, the bot looks for
// tournaments it may play in and joins them. Lichess lets bots into Arenas
// created with "bots allowed" (botsAllowed), listed among Lichess's own
// tournaments or those of a team the bot belongs to, and into the Swiss
// tournaments of its teams. Once joined, Lichess pairs the bot and sends the
// games as gameStart events, which the engine plays.

const (
	tourneyScanEvery = 2 * time.Minute
	// A started Arena pairs the bot only while it asks (pairMeAsap lasts a
	// minute), so it asks again this often while it has room for a game.
	tourneyPingEvery = 45 * time.Second
	// A tournament that would not take the bot is asked again after this
	// (its conditions, such as rated games played, may be met by then).
	tourneyRetry = 30 * time.Minute
	// Teams and tournaments looked at in one scan, at most.
	tourneyMaxTeams = 20
	tourneyPerTeam  = 30
)

// TournamentView describes a tournament the bot joined, or tried to, to the UI.
type TournamentView struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"` // arena, swiss
	Name     string `json:"name"`
	URL      string `json:"url"`
	TC       string `json:"tc"`
	Started  bool   `json:"started"`
	Joined   bool   `json:"joined"`
	Error    string `json:"error,omitempty"` // why Lichess did not take the bot
	StartsAt int64  `json:"startsAt,omitempty"`
}

// tourney is a tournament the bot found. Guarded by Bot.mu.
type tourney struct {
	id, kind, name, team string
	limit, increment     int
	startsAt, finishesAt time.Time
	started              bool
	joined               bool
	err                  string
	retryAt              time.Time
	pinged               time.Time
	seen                 bool // in the latest scan
}

func (t *tourney) path() string {
	if t.kind == "swiss" {
		return "/api/swiss/" + url.PathEscape(t.id)
	}
	return "/api/tournament/" + url.PathEscape(t.id)
}

// arenaInfo is an Arena as Lichess lists it.
type arenaInfo struct {
	ID       string `json:"id"`
	FullName string `json:"fullName"`
	Clock    struct {
		Limit     int `json:"limit"`
		Increment int `json:"increment"`
	} `json:"clock"`
	Variant     Variant         `json:"variant"`
	Status      int             `json:"status"` // 10 created, 20 started, 30 finished
	StartsAt    int64           `json:"startsAt"`
	FinishesAt  int64           `json:"finishesAt"`
	BotsAllowed bool            `json:"botsAllowed"`
	Position    json.RawMessage `json:"position"`
	TeamBattle  *struct {
		Teams []string `json:"teams"`
	} `json:"teamBattle"`
}

// swissInfo is a Swiss tournament as Lichess lists it.
type swissInfo struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Clock struct {
		Limit     int `json:"limit"`
		Increment int `json:"increment"`
	} `json:"clock"`
	Variant  string `json:"variant"`
	Status   string `json:"status"` // created, started, finished
	StartsAt string `json:"startsAt"`
}

// SetTournaments turns joining tournaments on or off. Turned off, the bot
// leaves the tournaments it joined.
func (b *Bot) SetTournaments(on bool) {
	b.mu.Lock()
	was := b.cfg.Tournaments
	b.cfg.Tournaments = on
	wake := b.tourneyWake
	b.mu.Unlock()
	switch {
	case on && !was && wake != nil:
		select {
		case wake <- struct{}{}:
		default:
		}
	case !on && was:
		go b.leaveTournaments()
	}
	b.emit()
}

// leaveTournaments withdraws from every tournament the bot joined (pausing
// in a started Arena) and forgets them.
func (b *Bot) leaveTournaments() {
	b.mu.Lock()
	client := b.client
	var joined []*tourney
	for _, t := range b.tourneys {
		if t.joined {
			joined = append(joined, t)
		}
	}
	b.tourneys = map[string]*tourney{}
	b.mu.Unlock()
	if client == nil {
		return
	}
	for _, t := range joined {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		client.call(ctx, "POST", t.path()+"/withdraw", url.Values{}, nil)
		cancel()
	}
	b.emit()
}

// followTournaments looks for tournaments to join until ctx ends.
func (b *Bot) followTournaments(ctx context.Context, gen int) {
	b.mu.Lock()
	wake := make(chan struct{}, 1)
	b.tourneyWake = wake
	b.mu.Unlock()
	var lastScan time.Time
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		b.mu.Lock()
		on, current := b.cfg.Tournaments, gen == b.gen
		b.mu.Unlock()
		if !current {
			return
		}
		if on && time.Since(lastScan) >= tourneyScanEvery {
			lastScan = time.Now()
			b.scanTournaments(ctx, gen)
		}
		if on {
			b.pingTournaments(ctx, gen)
		}
		select {
		case <-ctx.Done():
			return
		case <-wake:
			lastScan = time.Time{}
		case <-tick.C:
		}
	}
}

// scanTournaments finds the tournaments the bot may join, and joins them.
func (b *Bot) scanTournaments(ctx context.Context, gen int) {
	b.mu.Lock()
	client, acct := b.client, b.account
	b.mu.Unlock()
	if client == nil || acct == nil {
		return
	}
	found := map[string]*tourney{}
	// Lichess's own tournaments.
	var cur struct {
		Created []arenaInfo `json:"created"`
		Started []arenaInfo `json:"started"`
	}
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	if err := client.call(cctx, "GET", "/api/tournament", nil, &cur); err == nil {
		for _, a := range append(cur.Created, cur.Started...) {
			b.addArena(found, a, "")
		}
	}
	cancel()
	// Those of the bot's teams.
	for _, team := range b.botTeams(ctx, client, acct.ID) {
		cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		client.stream(cctx, client.HTTP, fmt.Sprintf("/api/team/%s/arena?max=%d", url.PathEscape(team), tourneyPerTeam), func(line []byte) error {
			var a arenaInfo
			if json.Unmarshal(line, &a) == nil {
				b.addArena(found, a, team)
			}
			return nil
		})
		client.stream(cctx, client.HTTP, fmt.Sprintf("/api/team/%s/swiss?max=%d", url.PathEscape(team), tourneyPerTeam), func(line []byte) error {
			var s swissInfo
			if json.Unmarshal(line, &s) == nil {
				b.addSwiss(found, s)
			}
			return nil
		})
		cancel()
		if ctx.Err() != nil {
			return
		}
	}

	b.mu.Lock()
	if gen != b.gen || !b.cfg.Tournaments {
		b.mu.Unlock()
		return
	}
	if b.tourneys == nil {
		b.tourneys = map[string]*tourney{}
	}
	for _, t := range b.tourneys {
		t.seen = false
	}
	var join []*tourney
	for id, f := range found {
		t := b.tourneys[id]
		if t == nil {
			t = f
			b.tourneys[id] = t
		} else {
			t.name, t.started, t.startsAt, t.finishesAt = f.name, f.started, f.startsAt, f.finishesAt
		}
		t.seen = true
		if !t.joined && time.Now().After(t.retryAt) {
			join = append(join, t)
		}
	}
	// Tournaments no longer listed are over.
	for id, t := range b.tourneys {
		if !t.seen {
			delete(b.tourneys, id)
		}
	}
	b.mu.Unlock()

	for _, t := range join {
		b.joinTournament(ctx, gen, client, t)
	}
	b.emit()
}

// botTeams lists the teams the bot belongs to.
func (b *Bot) botTeams(ctx context.Context, client *Client, me string) []string {
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var teams []struct {
		ID string `json:"id"`
	}
	if err := client.call(cctx, "GET", "/api/team/of/"+url.PathEscape(me), nil, &teams); err != nil {
		return nil
	}
	var ids []string
	for _, t := range teams {
		if t.ID != "" && len(ids) < tourneyMaxTeams {
			ids = append(ids, t.ID)
		}
	}
	return ids
}

// tourneyPlayable says whether the engine can play a tournament's games:
// a variant it plays (as the challenge policy allows), and not UltraBullet,
// which Lichess does not let bots play.
func (b *Bot) tourneyPlayable(variant string, limit, increment int, fromPosition bool) bool {
	b.mu.Lock()
	p := b.cfg.Policy
	b.mu.Unlock()
	switch {
	case !playableVariant(variant), SpeedOf(limit, increment) == "ultraBullet":
		return false
	case fromPosition && p.NoFromPosition:
		return false
	case variant == "chess960":
		return !p.NoChess960 && b.canChess960(SeekParams{Variant: "chess960"}) == nil
	}
	return true
}

func (b *Bot) addArena(found map[string]*tourney, a arenaInfo, team string) {
	if a.ID == "" || !a.BotsAllowed || a.Status >= 30 || found[a.ID] != nil {
		return
	}
	pos := len(a.Position) > 0 && string(a.Position) != "null"
	if !b.tourneyPlayable(a.Variant.Key, a.Clock.Limit, a.Clock.Increment, pos) {
		return
	}
	t := &tourney{id: a.ID, kind: "arena", name: a.FullName, limit: a.Clock.Limit, increment: a.Clock.Increment,
		started: a.Status == 20, startsAt: time.UnixMilli(a.StartsAt), finishesAt: time.UnixMilli(a.FinishesAt)}
	if a.TeamBattle != nil {
		// A team battle needs a team to play for: the one it was found
		// through, if that one takes part.
		for _, tm := range a.TeamBattle.Teams {
			if team != "" && strings.EqualFold(tm, team) {
				t.team = tm
			}
		}
		if t.team == "" {
			return
		}
	}
	found[a.ID] = t
}

func (b *Bot) addSwiss(found map[string]*tourney, s swissInfo) {
	if s.ID == "" || (s.Status != "created" && s.Status != "started") || found[s.ID] != nil {
		return
	}
	if !b.tourneyPlayable(s.Variant, s.Clock.Limit, s.Clock.Increment, false) {
		return
	}
	t := &tourney{id: s.ID, kind: "swiss", name: s.Name, limit: s.Clock.Limit, increment: s.Clock.Increment, started: s.Status == "started"}
	if at, err := time.Parse(time.RFC3339, s.StartsAt); err == nil {
		t.startsAt = at
	}
	found[s.ID] = t
}

// joinTournament joins one tournament (Lichess refuses when the bot does
// not meet its conditions: that is remembered, and asked again later).
func (b *Bot) joinTournament(ctx context.Context, gen int, client *Client, t *tourney) {
	form := url.Values{}
	if t.kind == "arena" {
		if t.team != "" {
			form.Set("team", t.team)
		}
		if t.started && b.roomForGame() {
			form.Set("pairMeAsap", "true")
		}
	}
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	err := client.call(cctx, "POST", t.path()+"/join", form, nil)
	cancel()
	b.mu.Lock()
	defer b.mu.Unlock()
	if gen != b.gen {
		return
	}
	if err != nil {
		t.err, t.retryAt = joinErrorText(err), time.Now().Add(tourneyRetry)
		return
	}
	t.joined, t.err = true, ""
	if form.Get("pairMeAsap") != "" {
		t.pinged = time.Now()
	}
}

func joinErrorText(err error) string {
	var api *APIError
	if e, ok := err.(*APIError); ok {
		api = e
	}
	if api != nil && (api.Status == http.StatusForbidden || api.Status == http.StatusUnauthorized) && strings.Contains(strings.ToLower(api.Message), "scope") {
		return "the API token lacks the tournament:write permission: create a new token with it"
	}
	if api != nil && api.Message != "" {
		return api.Message
	}
	return err.Error()
}

// roomForGame says whether the engine may take on another game now.
func (b *Bot) roomForGame() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.committedLocked("") < max(1, b.cfg.Policy.MaxGames)
}

// pingTournaments asks the started Arenas the bot joined to pair it, while
// it is not playing a game of theirs and has room for one.
func (b *Bot) pingTournaments(ctx context.Context, gen int) {
	b.mu.Lock()
	client := b.client
	var due []*tourney
	now := time.Now()
	if client != nil && b.committedLocked("") < max(1, b.cfg.Policy.MaxGames) {
		busy := map[string]bool{}
		for _, r := range b.games {
			if !r.finished && r.info != nil && r.info.TournamentID != "" {
				busy[r.info.TournamentID] = true
			}
		}
		for _, t := range b.tourneys {
			if t.joined && t.kind == "arena" && !busy[t.id] && now.Sub(t.pinged) >= tourneyPingEvery &&
				(t.started || (!t.startsAt.IsZero() && now.After(t.startsAt))) &&
				(t.finishesAt.IsZero() || now.Before(t.finishesAt)) {
				t.pinged = now
				due = append(due, t)
			}
		}
	}
	b.mu.Unlock()
	for _, t := range due {
		form := url.Values{"pairMeAsap": {"true"}}
		if t.team != "" {
			form.Set("team", t.team)
		}
		cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		client.call(cctx, "POST", t.path()+"/join", form, nil)
		cancel()
	}
}

// tournamentViewsLocked lists the tournaments for the UI, joined first,
// then by start.
func (b *Bot) tournamentViewsLocked() []TournamentView {
	base := strings.TrimRight(b.cfg.BaseURL, "/")
	if base == "" {
		base = DefaultBaseURL
	}
	out := []TournamentView{}
	for _, t := range b.tourneys {
		page := "/tournament/"
		if t.kind == "swiss" {
			page = "/swiss/"
		}
		v := TournamentView{ID: t.id, Kind: t.kind, Name: t.name, URL: base + page + t.id, Started: t.started, Joined: t.joined, Error: t.err,
			TC: fmt.Sprintf("%g+%d", float64(t.limit)/60, t.increment)}
		if !t.startsAt.IsZero() {
			v.StartsAt = t.startsAt.UnixMilli()
		}
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Joined != out[j].Joined {
			return out[i].Joined
		}
		if out[i].StartsAt != out[j].StartsAt {
			return out[i].StartsAt < out[j].StartsAt
		}
		return out[i].ID < out[j].ID
	})
	return out
}
