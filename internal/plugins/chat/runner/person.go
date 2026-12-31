package runner

import (
	"context"
	"encoding/json"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// firstWait is how long the rest of a call for one person waits for the first picture, past which they go
// by words, and firstLook how often it looks.
const (
	firstWait = 5 * time.Minute
	firstLook = 500 * time.Millisecond
)

// What the model hears of the picture the rest of a call for one person follow.
const (
	personHeld  = "The first picture is the others' reference, which holds the person's face."
	personWords = "This model takes no reference picture, so only the words hold the person's face and it may drift. Tell the user, and offer to make them again on a model that takes one, which models marks editsImages."
	personLate  = "The first picture couldn't be made in time to be the others' reference, so only the words hold the person's face and it may drift. Tell the user."
)

// keepPerson asks a picture made from the first for the same person in a scene of its own.
const keepPerson = "Keep the face and features of the person in the reference image; everything else is new."

// onePerson reports whether a call that says one person runs through its pictures can have the first of them
// hold their face: pictures on one model, of nobody whose own pictures it takes already.
func onePerson(said bool, args json.RawMessage) bool {
	var given struct {
		Kind               string
		Characters, Models []string
	}
	return said && json.Unmarshal(args, &given) == nil && (given.Kind == "" || given.Kind == "image") && len(given.Characters) == 0 && len(given.Models) < 2
}

// followFirst has a call for one person wait, once its first prompt has queued, for the picture that makes
// and gives it to the rest as a reference, where its model takes one. It is the queueing goroutine's.
func (b *Batch) followFirst() {
	jobs := b.shared.Jobs()
	if !b.person || len(jobs) == 0 {
		return
	}
	b.person = false
	if b.s.ModelCard(b.ctx, b.a, jobs[0].Model).References == 0 {
		b.told = personWords
		return
	}
	b.s.conversations.Wait(b.a.ID, b.c.ID, "Making the first picture, which the rest follow")
	first := b.made(jobs[0].ID)
	b.s.conversations.Wait(b.a.ID, b.c.ID, "")
	args := map[string]json.RawMessage{}
	var references []int64
	if first == 0 || json.Unmarshal(b.args, &args) != nil || args["references"] != nil && json.Unmarshal(args["references"], &references) != nil ||
		len(references) >= capability.MaxReferences {
		b.told = personLate
		return
	}
	args["references"], _ = json.Marshal(append(references, first))
	b.args, _ = json.Marshal(args)
	b.told, b.led = personHeld, true
}

// made is the picture a job makes, or 0 where it ends without one or firstWait runs out.
func (b *Batch) made(id int64) int64 {
	ctx, cancel := context.WithTimeout(b.ctx, firstWait)
	defer cancel()
	for {
		job, err := b.s.Store.Jobs.Job(ctx, b.a.ID, id)
		switch {
		case err != nil || job.Status == "failed" || job.Status == "cancelled":
			return 0
		case job.Status == "done":
			if len(job.ResultIDs) == 0 {
				return 0
			}
			return job.ResultIDs[0]
		}
		select {
		case <-ctx.Done():
			return 0
		case <-time.After(firstLook):
		}
	}
}

// following is a prompt as it queues: with what it keeps of the first picture, where it has it.
func (b *Batch) following(prompt string) string {
	if !b.led {
		return prompt
	}
	whole := prompt + "\n\n" + keepPerson
	writer.Wrote(b.ctx, prompt, whole, provenance.PromptStep{Step: provenance.StepChanged, Detail: "Keeps the person in the first picture"})
	return whole
}
