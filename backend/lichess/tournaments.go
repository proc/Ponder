package lichess

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
)

// Bot tournaments: while connected, the bot looks for the tournaments it
// may play in. Lichess lets bots into Arenas created with "bots allowed"
// (botsAllowed), listed among Lichess's own tournaments or those of a team
// the bot belongs to, and into the Swiss tournaments of its teams. They are
// listed for the UI, where each can be joined or left by hand; while
// Config.Tournaments is on, the bot also joins each by itself once it is
// about to start (tourneyJoinAhead). Once
// joined, Lichess pairs the bot and sends the games as gameStart events,
// which the engine plays.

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
	// Tournaments are joined by themselves only once they start within
	// this: teams list theirs days ahead, and joining them all would run
	// into Lichess's rate limits. Those further off are still listed (each
	// Arena read in full once per connection), so the ones the bot is in
	// already can be seen and left.
	tourneyJoinAhead = 12 * time.Hour
	// Arenas read in full in one scan, at most (to learn whether they allow
	// bots); the rest are read in the next scans.
	tourneyReadsPerScan = 30
)

// TournamentView describes a tournament open to the bot to the UI.
type TournamentView struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"` // arena, swiss
	Name    string `json:"name"`
	URL     string `json:"url"`
	TC      string `json:"tc"`
	Speed   string `json:"speed"`
	Variant string `json:"variant"`
	Rated   bool   `json:"rated"`
	Team    string `json:"team,omitempty"` // the team it was found through
	Players int    `json:"players"`
	Started bool   `json:"started"`
	Joined  bool   `json:"joined"`
	// Left by hand: not joined again by itself until joined by hand.
	Left       bool   `json:"left,omitempty"`
	Error      string `json:"error,omitempty"` // why Lichess did not take the bot
	StartsAt   int64  `json:"startsAt,omitempty"`
	FinishesAt int64  `json:"finishesAt,omitempty"`
	// Swiss: the round now, and how many.
	Round  int `json:"round,omitempty"`
	Rounds int `json:"rounds,omitempty"`
}

// tourney is a tournament the bot found. Guarded by Bot.mu.
type tourney struct {
	id, kind, name   string
	team             string // the team it was found through
	battle           bool   // a team battle: joined for team
	variant          string
	limit, increment int
	rated            bool
	players          int
	round, rounds    int
	startsAt         time.Time
	finishesAt       time.Time
	started          bool
	joined           bool
	auto             bool // joined by the bot itself (not by hand)
	left             bool // left by hand
	err              string
	retryAt          time.Time
	pinged           time.Time
	seen             bool // in the latest scan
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
	Variant    Variant `json:"variant"`
	Rated      bool    `json:"rated"`
	NbPlayers  int     `json:"nbPlayers"`
	Status     int     `json:"status"` // 10 created, 20 started, 30 finished
	StartsAt   int64   `json:"startsAt"`
	FinishesAt int64   `json:"finishesAt"`
	// Lichess's lists of Arenas leave botsAllowed out: only the Arena
	// itself (/api/tournament/{id}) has it, with "me" while the account is
	// in it (withdraw: paused).
	BotsAllowed *bool           `json:"botsAllowed"`
	Position    json.RawMessage `json:"position"`
	TeamBattle  *struct {
		Teams []string `json:"teams"`
	} `json:"teamBattle"`
	Me *struct {
		Withdraw bool `json:"withdraw"`
	} `json:"me"`
}

// swissInfo is a Swiss tournament as Lichess lists it.
type swissInfo struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Clock struct {
		Limit     int `json:"limit"`
		Increment int `json:"increment"`
	} `json:"clock"`
	Variant   string `json:"variant"`
	Rated     bool   `json:"rated"`
	NbPlayers int    `json:"nbPlayers"`
	Round     int    `json:"round"`
	NbRounds  int    `json:"nbRounds"`
	Status    string `json:"status"` // created, started, finished
	StartsAt  string `json:"startsAt"`
}

// SetTournaments turns joining tournaments by itself on or off. Turned off,
// the bot leaves the tournaments it joined by itself; those joined by hand
// stay.
func (b *Bot) SetTournaments(on bool) {
	b.mu.Lock()
	was := b.cfg.Tournaments
	b.cfg.Tournaments = on
	var leave []*tourney
	if !on && was {
		for _, t := range b.tourneys {
			if t.joined && t.auto {
				leave = append(leave, t)
			}
		}
	}
	client := b.client
	b.mu.Unlock()
	if on && !was {
		b.RefreshTournaments()
	}
	if len(leave) > 0 && client != nil {
		go func() {
			for _, t := range leave {
				b.withdraw(client, t)
			}
			b.emit()
		}()
	}
	b.emit()
}

// RefreshTournaments looks for tournaments again now.
func (b *Bot) RefreshTournaments() {
	b.mu.Lock()
	wake := b.tourneyWake
	b.mu.Unlock()
	if wake != nil {
		select {
		case wake <- struct{}{}:
		default:
		}
	}
}

// JoinTournament joins a tournament listed, by hand.
func (b *Bot) JoinTournament(id string) error {
	client, err := b.connected()
	if err != nil {
		return err
	}
	b.mu.Lock()
	t, gen := b.tourneys[id], b.gen
	if t != nil {
		t.left = false
	}
	b.mu.Unlock()
	if t == nil {
		return errors.New("that tournament is no longer listed")
	}
	err = b.joinTournament(context.Background(), gen, client, t, false)
	b.emit()
	if err != nil {
		return fmt.Errorf("Lichess did not let the bot join %s: %s", t.name, joinErrorText(err))
	}
	return nil
}

// LeaveTournament leaves a tournament (pauses, in a started Arena). The bot
// does not join it again by itself.
func (b *Bot) LeaveTournament(id string) error {
	client, err := b.connected()
	if err != nil {
		return err
	}
	b.mu.Lock()
	t := b.tourneys[id]
	b.mu.Unlock()
	if t == nil {
		return errors.New("that tournament is no longer listed")
	}
	err = b.withdraw(client, t)
	b.mu.Lock()
	if err == nil {
		t.left = true
	}
	b.mu.Unlock()
	b.emit()
	return err
}

// withdraw leaves one tournament.
func (b *Bot) withdraw(client *Client, t *tourney) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	err := client.call(ctx, "POST", t.path()+"/withdraw", url.Values{}, nil)
	cancel()
	if err == nil {
		b.mu.Lock()
		t.joined, t.auto = false, false
		b.mu.Unlock()
	}
	return err
}

// leaveTournaments withdraws from the tournaments the bot joined that
// would pair it while it is away (pausing in a started Arena) and forgets
// them all: on disconnecting. Arenas not started yet are kept: Lichess pairs
// a bot in an Arena only while it asks (pairMeAsap), and joining one again
// after leaving it counts toward Lichess's limit on joins (8 an hour, 30 a
// day, a team's tournament counting 2), which restarting the app would
// otherwise use up. The next connection finds them joined.
func (b *Bot) leaveTournaments() {
	b.mu.Lock()
	client := b.client
	var joined []*tourney
	for _, t := range b.tourneys {
		if t.joined && (t.kind != "arena" || t.started) {
			joined = append(joined, t)
		}
	}
	b.tourneys = map[string]*tourney{}
	b.arenaBots = nil // read again on connecting, to see what the bot is in
	b.mu.Unlock()
	if client == nil {
		return
	}
	for _, t := range joined {
		b.withdraw(client, t)
	}
}

// followTournaments keeps the list of tournaments up to date, joins them
// while that is on, and keeps the bot paired in started Arenas, until ctx
// ends.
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
		current := gen == b.gen
		b.mu.Unlock()
		if !current {
			return
		}
		if time.Since(lastScan) >= tourneyScanEvery {
			lastScan = time.Now()
			b.scanTournaments(ctx, gen)
		}
		b.pingTournaments(ctx, gen)
		select {
		case <-ctx.Done():
			return
		case <-wake:
			lastScan = time.Time{}
		case <-tick.C:
		}
	}
}

// scanTournaments lists the tournaments the bot may join, and joins them
// while that is on.
func (b *Bot) scanTournaments(ctx context.Context, gen int) {
	b.mu.Lock()
	client, acct := b.client, b.account
	b.mu.Unlock()
	if client == nil || acct == nil {
		return
	}
	found := map[string]*tourney{}
	// Arenas listed, with the team each was found through: those of the
	// bot's teams first, as they are the likeliest to allow bots.
	type listed struct {
		a    arenaInfo
		team string
	}
	var arenas []listed
	// The bot's teams.
	for _, team := range b.botTeams(ctx, client, acct.ID) {
		cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		client.stream(cctx, client.HTTP, fmt.Sprintf("/api/team/%s/arena?max=%d", url.PathEscape(team), tourneyPerTeam), func(line []byte) error {
			var a arenaInfo
			if json.Unmarshal(line, &a) == nil {
				arenas = append(arenas, listed{a, team})
			}
			return nil
		})
		client.stream(cctx, client.HTTP, fmt.Sprintf("/api/team/%s/swiss?max=%d", url.PathEscape(team), tourneyPerTeam), func(line []byte) error {
			var s swissInfo
			if json.Unmarshal(line, &s) == nil {
				b.addSwiss(found, s, team)
			}
			return nil
		})
		cancel()
		if ctx.Err() != nil {
			return
		}
	}
	// Lichess's own tournaments.
	var cur struct {
		Created []arenaInfo `json:"created"`
		Started []arenaInfo `json:"started"`
	}
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	if err := client.call(cctx, "GET", "/api/tournament", nil, &cur); err == nil {
		for _, a := range append(cur.Created, cur.Started...) {
			arenas = append(arenas, listed{a, ""})
		}
	}
	cancel()
	// Whether each allows bots, read from the Arena itself the first time
	// it is seen; reading it also says whether the bot is in it already
	// (joined on the website, say).
	b.mu.Lock()
	if b.arenaBots == nil {
		b.arenaBots = map[string]bool{}
	}
	b.mu.Unlock()
	inAlready := map[string]bool{}
	reads := 0
	for _, l := range arenas {
		a := l.a
		if !b.arenaCandidate(a) || found[a.ID] != nil {
			continue
		}
		if a.BotsAllowed == nil {
			b.mu.Lock()
			bots, known := b.arenaBots[a.ID]
			b.mu.Unlock()
			if !known {
				if reads >= tourneyReadsPerScan {
					continue
				}
				reads++
				// Only these fields: the Arena in full is shaped unlike the
				// lists (variant a string, startsAt a date), so it is not
				// read as an arenaInfo.
				var full struct {
					BotsAllowed *bool `json:"botsAllowed"`
					Me          *struct {
						Withdraw bool `json:"withdraw"`
					} `json:"me"`
				}
				cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
				err := client.call(cctx, "GET", "/api/tournament/"+url.PathEscape(a.ID), nil, &full)
				cancel()
				if ctx.Err() != nil {
					return
				}
				if err != nil {
					continue
				}
				bots = full.BotsAllowed != nil && *full.BotsAllowed
				b.mu.Lock()
				b.arenaBots[a.ID] = bots
				b.mu.Unlock()
				if full.Me != nil && !full.Me.Withdraw {
					inAlready[a.ID] = true
				}
			}
			a.BotsAllowed = &bots
		}
		b.addArena(found, a, l.team)
	}

	b.mu.Lock()
	if gen != b.gen {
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
	now := time.Now()
	for id, f := range found {
		t := b.tourneys[id]
		if t == nil {
			t = f
			b.tourneys[id] = t
			if inAlready[id] {
				t.joined = true
			}
		} else {
			t.name, t.started, t.players, t.round = f.name, f.started, f.players, f.round
			t.startsAt, t.finishesAt = f.startsAt, f.finishesAt
		}
		t.seen = true
		if b.cfg.Tournaments && !t.joined && !t.left && now.After(t.retryAt) && startsSoon(t.started, t.startsAt, now) {
			join = append(join, t)
		}
	}
	// Tournaments no longer listed are over.
	for id, t := range b.tourneys {
		if !t.seen {
			delete(b.tourneys, id)
		}
	}
	listedIDs := map[string]bool{}
	for _, l := range arenas {
		listedIDs[l.a.ID] = true
	}
	for id := range b.arenaBots {
		if !listedIDs[id] {
			delete(b.arenaBots, id)
		}
	}
	b.mu.Unlock()

	for _, t := range join {
		b.joinTournament(ctx, gen, client, t, true)
	}
	b.emit()
}

// startsSoon says whether a tournament is under way or starts within
// tourneyJoinAhead (or its start is not known).
func startsSoon(started bool, at time.Time, now time.Time) bool {
	return started || at.IsZero() || at.UnixMilli() <= 0 || at.Before(now.Add(tourneyJoinAhead))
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

// arenaCandidate says whether an Arena listed is one the bot might play
// in, apart from whether it allows bots.
func (b *Bot) arenaCandidate(a arenaInfo) bool {
	pos := len(a.Position) > 0 && string(a.Position) != "null"
	return a.ID != "" && a.Status < 30 && b.tourneyPlayable(a.Variant.Key, a.Clock.Limit, a.Clock.Increment, pos)
}

func (b *Bot) addArena(found map[string]*tourney, a arenaInfo, team string) {
	if a.BotsAllowed == nil || !*a.BotsAllowed || found[a.ID] != nil || !b.arenaCandidate(a) {
		return
	}
	t := &tourney{id: a.ID, kind: "arena", name: a.FullName, team: team, variant: a.Variant.Key,
		limit: a.Clock.Limit, increment: a.Clock.Increment, rated: a.Rated, players: a.NbPlayers,
		started: a.Status == 20, startsAt: time.UnixMilli(a.StartsAt), finishesAt: time.UnixMilli(a.FinishesAt)}
	if a.TeamBattle != nil {
		// A team battle needs a team to play for: the one it was found
		// through, if that one takes part.
		in := false
		for _, tm := range a.TeamBattle.Teams {
			in = in || (team != "" && strings.EqualFold(tm, team))
		}
		if !in {
			return
		}
		t.battle = true
	}
	found[a.ID] = t
}

func (b *Bot) addSwiss(found map[string]*tourney, s swissInfo, team string) {
	if s.ID == "" || (s.Status != "created" && s.Status != "started") || found[s.ID] != nil {
		return
	}
	if !b.tourneyPlayable(s.Variant, s.Clock.Limit, s.Clock.Increment, false) {
		return
	}
	t := &tourney{id: s.ID, kind: "swiss", name: s.Name, team: team, variant: s.Variant,
		limit: s.Clock.Limit, increment: s.Clock.Increment, rated: s.Rated, players: s.NbPlayers,
		round: s.Round, rounds: s.NbRounds, started: s.Status == "started"}
	if at, err := time.Parse(time.RFC3339, s.StartsAt); err == nil {
		t.startsAt = at
	}
	found[s.ID] = t
}

// joinTournament joins one tournament, by itself (auto) or by hand. When
// Lichess refuses (the bot does not meet its conditions), that is
// remembered, and the bot asks again later.
func (b *Bot) joinTournament(ctx context.Context, gen int, client *Client, t *tourney, auto bool) error {
	form := url.Values{}
	if t.kind == "arena" {
		if t.battle {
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
		return err
	}
	if err != nil {
		t.err, t.retryAt = joinErrorText(err), time.Now().Add(tourneyRetry)
		return err
	}
	t.joined, t.err, t.auto = true, "", auto
	if form.Get("pairMeAsap") != "" {
		t.pinged = time.Now()
	}
	return nil
}

func joinErrorText(err error) string {
	var api *APIError
	if errors.As(err, &api) {
		if (api.Status == http.StatusForbidden || api.Status == http.StatusUnauthorized) && strings.Contains(strings.ToLower(api.Message), "scope") {
			return "the API token lacks the tournament:write permission: create a new token with it"
		}
		if api.Message != "" {
			return api.Message
		}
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
		if t.battle {
			form.Set("team", t.team)
		}
		cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		client.call(cctx, "POST", t.path()+"/join", form, nil)
		cancel()
	}
}

// tournamentViewsLocked lists the tournaments for the UI: joined first,
// then under way, then by start.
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
		v := TournamentView{ID: t.id, Kind: t.kind, Name: t.name, URL: base + page + t.id, Team: t.team,
			TC: fmt.Sprintf("%g+%d", float64(t.limit)/60, t.increment), Speed: SpeedOf(t.limit, t.increment),
			Variant: t.variant, Rated: t.rated, Players: t.players, Started: t.started, Joined: t.joined,
			Left: t.left, Error: t.err, Round: t.round, Rounds: t.rounds}
		if v.Variant == "" {
			v.Variant = "standard"
		}
		if !t.startsAt.IsZero() {
			v.StartsAt = t.startsAt.UnixMilli()
		}
		if !t.finishesAt.IsZero() {
			v.FinishesAt = t.finishesAt.UnixMilli()
		}
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Joined != out[j].Joined {
			return out[i].Joined
		}
		if out[i].Started != out[j].Started {
			return out[i].Started
		}
		if out[i].StartsAt != out[j].StartsAt {
			return out[i].StartsAt < out[j].StartsAt
		}
		return out[i].ID < out[j].ID
	})
	return out
}
