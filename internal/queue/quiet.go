package queue

import (
	"context"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/store/jobs"
)

// SetQuiet sets how long after anyone's own work last changed Dream's waiting work stays waiting,
// so a long background run doesn't start between a person's runs.
func (q *Queue) SetQuiet(quiet time.Duration) { q.quiet = quiet }

// SetOnAttend registers a hook called whenever someone is active in Studio (Attend), such as
// unifying Background's idle clock with the queue's.
func (q *Queue) SetOnAttend(fn func()) { q.onAttend = fn }

// Attend records that someone is here with no work in the queue yet: writing in the composer or
// sending Chat a message. Dream's work stays waiting for the quiet time after it, as after their work.
func (q *Queue) Attend() {
	if q != nil {
		q.attended.Store(time.Now().UnixMilli())
		if q.onAttend != nil {
			q.onAttend()
		}
	}
}

// Attended is when someone was last here without queued work, in Unix milliseconds; 0 for never.
func (q *Queue) Attended() int64 {
	if q == nil {
		return 0
	}
	return q.attended.Load()
}

// lastHere is when anyone's own work last changed or they were last here, in Unix milliseconds.
func (q *Queue) lastHere(ctx context.Context) (int64, error) {
	changed, err := q.db.Jobs.OwnWorkChanged(ctx)
	return max(changed, q.attended.Load()), err
}

// Unattended reports whether nobody is here: nothing but Dream runs or waits, and nobody's own
// work changed, nor were they here, within the quiet time. Background writers use Radiance's models only then.
func (q *Queue) Unattended(ctx context.Context) bool {
	away, err := q.db.Jobs.Away(ctx)
	if err != nil || !away {
		return false
	}
	if q.quiet <= 0 {
		return true
	}
	changed, err := q.lastHere(ctx)
	return err == nil && time.Since(time.UnixMilli(changed)) >= q.quiet
}

// QuietUntil is when a job of Dream's may start, going by when people last worked or were here. One stopped for
// their work waits twice as long, so it starts once the quiet is likelier to last, and never longer, so Dream
// still gets going between a person's sessions.
func (q *Queue) QuietUntil(ctx context.Context, job int64) (time.Time, error) {
	if q == nil || q.quiet <= 0 {
		return time.Time{}, nil
	}
	q.mu.Lock()
	quiet := q.quiet << min(q.stopped[job], 1)
	q.mu.Unlock()
	changed, err := q.lastHere(ctx)
	return time.UnixMilli(changed).Add(quiet), err
}

// quietHolds reports whether anyone's own work changed or they were here within the quiet time,
// and looks again once it has passed. Callers must not hold q.mu. When the queue can't be read, Dream's work waits.
func (q *Queue) quietHolds(job jobs.Job) bool {
	if q.quiet <= 0 {
		return false
	}
	until, err := q.QuietUntil(q.ctx, job.ID)
	if err != nil {
		if q.ctx.Err() == nil {
			slog.Error("read when people's work last changed; Dream's waits", "error", err)
		}
		return true
	}
	delay := time.Until(until)
	if delay <= 0 {
		return false
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.ctx.Err() != nil {
		return true
	}
	// All waiting jobs share the timer, so one that waits longer never holds back another.
	if q.quietCancel != nil {
		if !until.Before(q.quietUntil) {
			return true
		}
		q.quietCancel()
	}
	tctx, cancel := context.WithCancel(q.ctx)
	q.quietCancel, q.quietUntil = cancel, until
	q.wg.Go(func() {
		defer cancel()
		if Sleep(tctx, delay) != nil {
			return
		}
		q.mu.Lock()
		if tctx.Err() == nil {
			q.quietCancel = nil
		}
		q.mu.Unlock()
		q.releaseNext()
	})
	return true
}

// dreamFinishing is how near its end a running Dream request may be and still finish when a
// person's work needs the GPUs: stopping it later would throw away more than the person waits.
const dreamFinishing = time.Minute

// yieldDream stops Dream's requests, so a person's new work has the GPUs; each goes back to wait
// as it was, counting as neither a failure nor a try. One Radiance has started finishes only when
// its progress says it ends within dreamFinishing. q.mu must not be held.
func (q *Queue) yieldDream() {
	q.mu.Lock()
	var dream []*run
	for _, other := range q.active {
		if other.dream && other.paced {
			dream = append(dream, other)
		}
	}
	q.mu.Unlock()
	for _, active := range dream {
		active.mu.Lock()
		stop := !active.finishing && !nearlyDone(active.job, active.sent)
		if stop {
			active.requeue = true
			active.cancel()
		}
		started, id := stop && !active.sent.IsZero(), active.job.ID
		active.mu.Unlock()
		if started {
			q.mu.Lock()
			q.stopped[id]++
			q.mu.Unlock()
		}
	}
}

// nearlyDone reports whether a running job's progress since it was sent says it ends within
// dreamFinishing.
func nearlyDone(job jobs.Job, sent time.Time) bool {
	left, ok := remaining(job, sent)
	return ok && job.Status == "running" && left < dreamFinishing
}

// remaining is how long a job sent at sent has left at its pace so far, false while that can't be told.
func remaining(job jobs.Job, sent time.Time) (time.Duration, bool) {
	if job.Progress <= 0 || sent.IsZero() {
		return 0, false
	}
	return time.Since(sent) * time.Duration(100-job.Progress) / time.Duration(job.Progress), true
}
