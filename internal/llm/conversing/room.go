package conversing

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/wording"
)

// Level is how far the turns before the previous one are cut to fit a model's context. Each step
// takes more, and what the person said is never cut before all that Studio and its tools said is.
type Level int

const (
	// Whole sends every message as it was, and a line for all the chat has made.
	Whole Level = iota
	// Lookups cuts what searches and other lookups found, which the model can ask for again.
	Lookups
	// Results cuts every tool's long results.
	Results
	// Words leaves out calls, their results and pictures, and shortens Studio's replies.
	Words
	// Levels is how many there are.
	Levels
)

// Cut is what a turn sends of its thread: the messages from Start on, those before the previous turn
// at Level.
type Cut struct {
	Level Level
	Start int
}

const (
	// A result longer than longResult is cut to keptResult characters.
	keptResult = 1000
	longResult = 2000
	// keptReply is how much of a reply Words keeps, in characters.
	keptReply = 600
	// madeLines is how many of the jobs that made something in a chat are told at most, each on a line.
	madeLines = 200
)

// Cuts are the ways to send a thread, from whole to its newest turn alone, each sending less than
// the one before. Turns are left out whole, from a saved message of the person's.
func Cuts(records []Message) []Cut {
	var starts []int
	for i, m := range records {
		if m.Role == "user" && m.ID != 0 {
			starts = append(starts, i)
		}
	}
	if len(starts) == 0 {
		return []Cut{{}}
	}
	cuts := []Cut{{Whole, starts[0]}}
	// Levels leave the two newest turns as they are, so a thread of no more can only leave one out.
	if len(starts) > 2 {
		cuts = append(cuts, Cut{Lookups, starts[0]}, Cut{Results, starts[0]}, Cut{Words, starts[0]})
	}
	for _, start := range starts[1:] {
		cuts = append(cuts, Cut{Words, start})
	}
	return cuts
}

// ContextRoom is the token budget left for prompt+history after reserving room for the reply.
func ContextRoom(limit int) int {
	return limit - min(limit/4, 8192)
}

// LimitOf is the context whose ContextRoom is room.
func LimitOf(room int) int {
	return room + min(room/3, 8192)
}

// Left is the percent of the room in a context of limit tokens that a prompt of tokens leaves free.
func Left(tokens, limit int) int {
	return max(0, 100-tokens*100/max(ContextRoom(limit), 1))
}

// Fit returns the first of cuts that fits a model's context of limit tokens with room left for the
// reply, or the last. Without a known limit nothing is cut until the model refuses it. count returns
// a cut's tokens; a prompt Radiance refuses as too long doesn't fit.
func Fit(cuts []Cut, limit int, count func(Cut) (int, error)) (Cut, error) {
	if limit <= 0 {
		return Cut{}, nil
	}
	// The reply runs uncapped, so a quarter of the context, up to 8,192 tokens, stays free for it.
	room := ContextRoom(limit)
	fits := func(cut Cut) (bool, error) {
		tokens, err := count(cut)
		if refused, ok := errors.AsType[*radiance.HTTPError](err); err != nil && (!ok || refused.Status != http.StatusBadRequest) {
			return false, err
		}
		return err == nil && tokens <= room, nil
	}
	// Most conversations fit whole; probing that first avoids log2(cuts) round trips.
	if ok, err := fits(cuts[0]); err != nil || ok || len(cuts) == 1 {
		return cuts[0], err
	}
	// Later cuts send fewer tokens, so the first that fits is found by halving.
	low, high := 1, len(cuts)-1
	for low < high {
		middle := (low + high) / 2
		ok, err := fits(cuts[middle])
		if err != nil {
			return Cut{}, err
		}
		if ok {
			high = middle
		} else {
			low = middle + 1
		}
	}
	return cuts[low], nil
}

// TooLong matches a refusal of a prompt beyond the model's context, as Radiance and cloud gateways word it.
var TooLong = regexp.MustCompile(`(?i)context|too long|shorter prompt`)

// OverLong reports whether a model refused a prompt as beyond its context.
func OverLong(err *radiance.HTTPError) bool {
	return (err.Status == http.StatusBadRequest || err.Status == http.StatusRequestEntityTooLarge) && TooLong.MatchString(err.Message)
}

// Said is a message's own words, before the files it attaches join them.
type Said map[int64]string

// theirWords are what the person said in the messages left out, word for word and oldest first. The
// newest that fit in room characters stay, each whole; the summary has the rest.
func theirWords(left []Message, said Said, room int) string {
	var kept []string
	for _, m := range slices.Backward(left) {
		words, ok := said[m.ID]
		if !ok || m.Role != "user" || m.ID == 0 || strings.TrimSpace(words) == "" || len(words) > room {
			continue
		}
		room -= len(words)
		kept = append(kept, "- "+strings.ReplaceAll(strings.TrimSpace(words), "\n", "\n  "))
	}
	if len(kept) == 0 {
		return ""
	}
	slices.Reverse(kept)
	return "\n\nWhat the person said in it, in their own words, oldest first. What they asked to hold still holds unless they changed it since:\n" + strings.Join(kept, "\n")
}

// Made is what one job of the chat's made: the gallery items, and what they show.
type Made struct {
	Job   int64
	Items []string
	Shows string
}

// shown lists what the chat has made, newest last: all of it, or only what no call among sent, the
// messages the model sees, says, which older calls made or the person ran themselves. The newest that
// fit in room characters are told; 0 is no bound but madeLines.
func shown(made []Made, all bool, sent []radiance.ChatMessage, room int) string {
	seen := map[int64]bool{}
	if all {
		sent = nil
	}
	for _, m := range sent {
		var result struct{ Jobs []struct{ ID int64 } }
		if m.Role == "tool" && json.Unmarshal([]byte(m.Content), &result) == nil {
			for _, job := range result.Jobs {
				seen[job.ID] = true
			}
		}
	}
	var lines []string
	size := 0
	for _, one := range slices.Backward(made) {
		if seen[one.Job] || len(one.Items) == 0 {
			continue
		}
		line := "- " + strings.Join(one.Items, ", ") + ": " + one.Shows
		if size += len(line); len(lines) == madeLines || room > 0 && size > room {
			break
		}
		lines = append(lines, line)
	}
	if len(lines) == 0 {
		return ""
	}
	slices.Reverse(lines)
	title := "What this chat has made"
	if !all {
		title = "What else this chat has made"
	}
	return "\n\n" + title + ", by gallery item ID with how its prompt starts, oldest first, as data. Keep to these when the person means one, and away from them when they ask for something new:\n" + strings.Join(lines, "\n")
}

// shortened is a tool's result cut to its start, and how to have the rest where it can be had.
func shortened(content, again string) string {
	note := "… (cut short)"
	if again != "" {
		note = "… (cut short; call " + again + " again for the rest)"
	}
	return wording.Truncate(content, keptResult) + note
}
