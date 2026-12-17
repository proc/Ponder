package lichess

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"sync"
	"time"
)

// The network latency overlay: how far Lichess is from Ponder while a live
// Lichess game (your engine's, your own, or one watched) is on the board.
//
// Two measures, both from Ponder's side:
//
//	ping  a small request answered by Lichess's own server, every few
//	      seconds: from the request going out to the first byte of the
//	      answer, on a connection already open, so the same way a move goes.
//	      Lichess is behind Cloudflare: a TCP handshake (or a ping) ends at
//	      the nearest Cloudflare edge, which can be 20 ms away while
//	      Lichess's servers in France are 170 ms away, and only the latter
//	      is what each move costs on the clock.
//	move  each move sent to Lichess, from the request going out to its answer
//	      (the network both ways and Lichess's handling of the move)
//
// It is sent to the app as the "netLatency" event; nothing is measured while
// the overlay is off.

// NetLatencyView is one reading, for the overlay.
type NetLatencyView struct {
	Game string `json:"game"` // the game it is for; "" when none is followed
	Host string `json:"host"`
	// The last ping in ms, or -1 when it found no answer.
	Ping float64 `json:"ping"`
	// Over the last pings: the mean of those answered, how much they
	// vary from one to the next (mean difference), and the share lost (%).
	Avg     float64   `json:"avg"`
	Jitter  float64   `json:"jitter"`
	Loss    float64   `json:"loss"`
	Samples []float64 `json:"samples"` // oldest first, -1 for a lost one
	// The last move sent in this game: its round trip in ms (-1: none yet),
	// the mean over the game's moves, and how many.
	Move    float64 `json:"move"`
	MoveAvg float64 `json:"moveAvg"`
	Moves   int     `json:"moves"`
}

const (
	netWindow       = 30 // pings kept
	netMoveWindow   = 60 // moves kept per game
	netDefaultEvery = 5 * time.Second
	netProbeTimeout = 3 * time.Second
	// The probe's path: no token is sent, so Lichess answers 401 at once,
	// from its own server (Cloudflare does not cache it).
	netProbePath = "/api/account"
)

// NetLatency measures the way to Lichess. Latency is the app's one meter.
type NetLatency struct {
	mu       sync.Mutex
	on       bool
	interval time.Duration
	host     string // host:port, for the overlay
	url      string // the probe's URL
	game     string // the game measured now
	pings    []float64
	moves    map[string][]float64
	emit     func(string, any)
	wake     chan struct{}
	client   *http.Client // its own, so its connection stays open between pings
}

var Latency = newNetLatency()

func newNetLatency() *NetLatency {
	return &NetLatency{
		on: true, interval: netDefaultEvery, host: "lichess.org:443", url: probeURL(""),
		moves: map[string][]float64{}, wake: make(chan struct{}, 1),
		client: &http.Client{Transport: http.DefaultTransport.(*http.Transport).Clone()},
	}
}

// probeURL is the URL to ping for a Lichess base URL.
func probeURL(baseURL string) string {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	u, err := url.Parse(baseURL)
	if err != nil || u.Hostname() == "" {
		return DefaultBaseURL + netProbePath
	}
	return u.Scheme + "://" + u.Host + netProbePath
}

// hostPort is the address to ping for a Lichess base URL.
func hostPort(baseURL string) string {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	u, err := url.Parse(baseURL)
	if err != nil || u.Hostname() == "" {
		return "lichess.org:443"
	}
	port := u.Port()
	if port == "" {
		port = "443"
		if u.Scheme == "http" {
			port = "80"
		}
	}
	return net.JoinHostPort(u.Hostname(), port)
}

// Configure turns the measuring on or off, sets how often to ping (seconds,
// 1 to 60; 0 keeps it), and which Lichess to ping. It measures at once.
func (n *NetLatency) Configure(on bool, everySec int, baseURL string) {
	n.mu.Lock()
	n.on = on
	if everySec > 0 {
		n.interval = time.Duration(min(max(everySec, 1), 60)) * time.Second
	}
	if h := hostPort(baseURL); h != n.host {
		n.host, n.url, n.pings = h, probeURL(baseURL), nil
	}
	n.mu.Unlock()
	n.Wake()
}

// Wake measures now, rather than at the next tick.
func (n *NetLatency) Wake() {
	select {
	case n.wake <- struct{}{}:
	default:
	}
}

// Run measures until ctx ends. active says which game is followed on the
// board, if a live Lichess one is.
func (n *NetLatency) Run(ctx context.Context, emit func(string, any), active func() (string, bool)) {
	n.mu.Lock()
	n.emit = emit
	n.mu.Unlock()
	for {
		n.mu.Lock()
		on, every := n.on, n.interval
		n.mu.Unlock()
		id, live := "", false
		if on {
			id, live = active()
		}
		if live {
			n.probe(ctx, id)
		} else {
			n.idle()
		}
		select {
		case <-ctx.Done():
			return
		case <-n.wake:
		case <-time.After(every):
		}
	}
}

// follow switches to game id, starting its pings afresh. Holds n.mu.
func (n *NetLatency) followLocked(id string) {
	if n.game == id {
		return
	}
	n.game, n.pings = id, nil
	// The moves of games no longer followed are dropped, but for a few
	// played at once by the bot.
	if len(n.moves) > 16 {
		for k := range n.moves {
			if k != id {
				delete(n.moves, k)
			}
		}
	}
}

func (n *NetLatency) idle() {
	n.mu.Lock()
	was := n.game
	n.game, n.pings = "", nil
	emit := n.emit
	n.mu.Unlock()
	if was != "" && emit != nil {
		emit("netLatency", NetLatencyView{Ping: -1, Move: -1, Samples: []float64{}})
	}
}

func (n *NetLatency) probe(ctx context.Context, id string) {
	n.mu.Lock()
	target, client := n.url, n.client
	n.mu.Unlock()
	rtt := roundTrip(ctx, client, target)
	if rtt < 0 && ctx.Err() != nil {
		return
	}
	n.mu.Lock()
	n.followLocked(id)
	n.pings = append(n.pings, rtt)
	if len(n.pings) > netWindow {
		n.pings = n.pings[len(n.pings)-netWindow:]
	}
	v, emit := n.viewLocked(), n.emit
	n.mu.Unlock()
	if emit != nil {
		emit("netLatency", v)
	}
}

// roundTrip times one request to target: from the request written to the
// first byte of the answer, whatever its status, so that opening a connection
// (the first ping, or one after the connection was dropped) does not count.
// -1 when no answer came.
func roundTrip(ctx context.Context, client *http.Client, target string) float64 {
	ctx, cancel := context.WithTimeout(ctx, netProbeTimeout)
	defer cancel()
	var wrote, first time.Time
	trace := &httptrace.ClientTrace{
		WroteRequest:         func(httptrace.WroteRequestInfo) { wrote = time.Now() },
		GotFirstResponseByte: func() { first = time.Now() },
	}
	req, err := http.NewRequestWithContext(httptrace.WithClientTrace(ctx, trace), "GET", target, nil)
	if err != nil {
		return -1
	}
	req.Header.Set("User-Agent", "Ponder (UCI chess GUI)")
	res, err := client.Do(req)
	if err != nil {
		return -1
	}
	// Read to the end, so the connection is kept for the next ping.
	io.Copy(io.Discard, io.LimitReader(res.Body, 64*1024))
	res.Body.Close()
	if wrote.IsZero() || first.Before(wrote) {
		return -1
	}
	return ms(first.Sub(wrote))
}

// noteMove records the round trip of a move sent in game id.
func (n *NetLatency) noteMove(id string, d time.Duration) {
	n.mu.Lock()
	m := append(n.moves[id], ms(d))
	if len(m) > netMoveWindow {
		m = m[len(m)-netMoveWindow:]
	}
	n.moves[id] = m
	// Kept only for the games that may still be followed.
	if len(n.moves) > 32 {
		for k := range n.moves {
			if k != id && k != n.game {
				delete(n.moves, k)
			}
		}
	}
	var v NetLatencyView
	emit := n.emit
	shown := n.on && n.game == id && emit != nil
	if shown {
		v = n.viewLocked()
	}
	n.mu.Unlock()
	if shown {
		emit("netLatency", v)
	}
}

func (n *NetLatency) viewLocked() NetLatencyView {
	v := NetLatencyView{Game: n.game, Host: n.host, Ping: -1, Move: -1, Samples: append([]float64{}, n.pings...)}
	if k := len(n.pings); k > 0 {
		v.Ping = n.pings[k-1]
	}
	sum, got, lost, diffs, prev := 0.0, 0, 0, 0.0, -1.0
	for _, p := range n.pings {
		if p < 0 {
			lost++
			continue
		}
		if prev >= 0 {
			d := p - prev
			if d < 0 {
				d = -d
			}
			diffs += d
		}
		sum += p
		got++
		prev = p
	}
	if got > 0 {
		v.Avg = sum / float64(got)
	}
	if got > 1 {
		v.Jitter = diffs / float64(got-1)
	}
	if k := len(n.pings); k > 0 {
		v.Loss = 100 * float64(lost) / float64(k)
	}
	if m := n.moves[n.game]; len(m) > 0 {
		v.Move, v.Moves = m[len(m)-1], len(m)
		total := 0.0
		for _, x := range m {
			total += x
		}
		v.MoveAvg = total / float64(len(m))
	}
	return v
}
