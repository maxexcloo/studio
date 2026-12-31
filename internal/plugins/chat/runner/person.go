package runner

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// The rest of a call for one person waits for the first picture until it has been made for firstWait, or has
// waited its own turn for queueWait, looking each firstLook. firstTries is how many pictures may fail to be it.
const (
	firstWait  = 5 * time.Minute
	queueWait  = 30 * time.Minute
	firstLook  = 500 * time.Millisecond
	firstTries = 2
)

// making is what the chat shows meanwhile.
const making = "Making the first picture, which the rest follow"

// What the model hears of the picture the rest of a call for one person follow.
const (
	personHeld = "Picture %d is the others' reference. For more of this person in a later reply, pass it in references instead of same_person and end each prompt with: " + keepPerson
	drifts     = " so the person's face may drift. Tell the user"
	personFree = "This model takes no reference picture," + drifts + ", and offer one that does, marked editsImages in models."
	personLost = "The first picture failed," + drifts + "."
	personLate = "The first picture took too long," + drifts + "."
)

// errFirstStopped ends a batch whose first picture the person cancelled.
var errFirstStopped = errors.New("The person cancelled the first picture")

const cutByFirst = "The person cancelled the first picture, which the rest were to follow, so none of the rest queued."

// keepPerson asks a picture made from the first for the same person in a scene of its own.
const keepPerson = "Keep the face and features of the person in the reference image; the rest is as described here."

// A follow is the picture later calls of the same run follow, by the run's turn and title.
type follow struct {
	run     string
	picture int64
}

// onePerson reports whether a call that says one person runs through its pictures can have the first of them
// hold their face: pictures on one model, with no pictures of its own to follow.
func onePerson(said bool, args json.RawMessage) bool {
	var given struct {
		Kind               string
		Characters, Models []string
		References         []int64
	}
	return said && json.Unmarshal(args, &given) == nil && (given.Kind == "" || given.Kind == "image") &&
		len(given.Characters) == 0 && len(given.References) == 0 && len(given.Models) < 2
}

// samePeople reports whether the same people run through a call's prompts, which may describe them alike: one
// it says does, or its saved characters.
func samePeople(said bool, args json.RawMessage) bool {
	var given struct{ Characters []string }
	_ = json.Unmarshal(args, &given)
	return said || len(given.Characters) > 0
}

// sameRun names what a call's pictures are part of, which further calls of one request share, or "" without a title
// or for a call run again, which makes a first picture of its own.
func (b *Batch) sameRun() string {
	if b.rerun {
		return ""
	}
	var given struct{ Title string }
	_ = json.Unmarshal(b.args, &given)
	if given.Title = strings.ToLower(strings.TrimSpace(given.Title)); given.Title == "" {
		return ""
	}
	return b.c.Turn + "/" + given.Title
}

// followFirst has a call for one person wait, once its first prompt has queued, for the picture that makes
// and gives it to the rest as a reference, where its model takes one. A further call of the same run follows
// the same picture from its own first prompt. It is the queueing goroutine's.
func (b *Batch) followFirst() {
	if !b.person {
		return
	}
	run := b.sameRun()
	b.s.mu.Lock()
	known := b.s.follows[b.c.ID]
	b.s.mu.Unlock()
	if run != "" && known.run == run {
		b.person = false
		b.lead(known.picture)
		return
	}
	jobs := b.shared.Jobs()
	if len(jobs) == 0 {
		return
	}
	first := jobs[len(jobs)-1]
	if !b.takesPicture(first.Model) {
		b.person, b.told = false, personFree
		return
	}
	b.holding.Store(true)
	b.s.conversations.Wait(b.a.ID, b.c.ID, making)
	picture, why := b.made(first.ID)
	b.holding.Store(false)
	b.s.conversations.Wait(b.a.ID, b.c.ID, "")
	b.tries++
	switch {
	case b.ctx.Err() != nil:
	case why == "cancelled":
		b.cancel(errFirstStopped)
	case why == "failed" && b.tries < firstTries:
		// The next prompt's picture may be it instead.
		return
	case why == "failed":
		b.told = personLost
	case picture == 0:
		b.told = personLate
	default:
		if run != "" {
			b.s.mu.Lock()
			b.s.follows[b.c.ID] = follow{run, picture}
			b.s.mu.Unlock()
		}
		b.lead(picture)
	}
	b.person = false
}

// lead has the prompts still to queue follow a picture.
func (b *Batch) lead(picture int64) {
	args := map[string]json.RawMessage{}
	if json.Unmarshal(b.args, &args) != nil {
		return
	}
	args["references"], _ = json.Marshal([]int64{picture})
	b.args, _ = json.Marshal(args)
	b.told, b.led = fmt.Sprintf(personHeld, picture), true
}

// takesPicture reports whether a model takes a reference picture, by its card or, for a cloud one while
// Radiance can't be asked, by what the cloud says of it.
func (b *Batch) takesPicture(model string) bool {
	card := b.s.ModelCard(b.ctx, b.a, model)
	if card.Kind == "" && b.s.Cloud != nil && b.s.Cloud.Generation != nil {
		card, _ = b.s.Cloud.Generation(model)
	}
	return takes(card)
}

func takes(card capability.Set) bool {
	return card.Kind == "image" && (card.Edit || card.References > 0)
}

// made is the picture a job makes, or 0 where it takes too long, or ends without one, which why then says.
func (b *Batch) made(id int64) (picture int64, why string) {
	queued, begun := time.Now(), time.Time{}
	for {
		job, err := b.s.Store.Jobs.Job(b.ctx, b.a.ID, id)
		switch {
		case err != nil:
			return 0, "failed"
		case job.Status == "failed" || job.Status == "cancelled":
			return 0, job.Status
		case job.Status == "done" && len(job.ResultIDs) == 0:
			return 0, "failed"
		case job.Status == "done":
			return job.ResultIDs[0], ""
		case job.Status == "queued":
			begun = time.Time{}
		case begun.IsZero():
			begun = time.Now()
		}
		if !begun.IsZero() && time.Since(begun) > firstWait || time.Since(queued) > queueWait {
			return 0, ""
		}
		select {
		case <-b.ctx.Done():
			return 0, ""
		case <-time.After(firstLook):
		}
	}
}

// Shows is what the chat shows while the call is written: line, unless the first picture is being made.
func (b *Batch) Shows(line string) string {
	if b.holding.Load() {
		return making
	}
	return line
}

// following is a prompt as it queues: with what it keeps of the picture it follows, where it has one.
func (b *Batch) following(prompt string) string {
	if !b.led {
		return prompt
	}
	whole := prompt + "\n\n" + keepPerson
	writer.Wrote(b.ctx, prompt, whole, provenance.PromptStep{Step: provenance.StepChanged, Detail: "Keeps the person in the first picture"})
	return whole
}
