package upkeep

import "time"

// Window is a daily span of local time from From to To after midnight, crossing midnight when To
// is earlier. The zero Window is the whole day.
type Window struct {
	From, To time.Duration
	Location *time.Location
}

// Open reports whether the window is open at now.
func (w Window) Open(now time.Time) bool {
	if w.Location == nil || w.From == w.To {
		return true
	}
	hour, minute, second := now.In(w.Location).Clock()
	at := time.Duration(hour)*time.Hour + time.Duration(minute)*time.Minute + time.Duration(second)*time.Second
	if w.From < w.To {
		return w.From <= at && at < w.To
	}
	return at >= w.From || at < w.To
}

// Next is when the window next opens, or zero while it is open or unset.
func (w Window) Next(now time.Time) time.Time {
	if w.Open(now) {
		return time.Time{}
	}
	local := now.In(w.Location)
	start := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, w.Location).Add(w.From)
	if !start.After(now) {
		start = time.Date(local.Year(), local.Month(), local.Day()+1, 0, 0, 0, 0, w.Location).Add(w.From)
	}
	return start
}

// lastClose is when the window last closed, or the last midnight for a whole-day window.
func (w Window) lastClose(now time.Time) time.Time {
	location, to := w.Location, w.To
	if location == nil || w.From == w.To {
		location, to = time.Local, 0
	}
	local := now.In(location)
	end := time.Date(local.Year(), local.Month(), local.Day(), 0, int(to.Minutes()), 0, 0, location)
	if end.After(now) {
		end = time.Date(local.Year(), local.Month(), local.Day()-1, 0, int(to.Minutes()), 0, 0, location)
	}
	return end
}
