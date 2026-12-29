package writer

import (
	"regexp"
	"time"
)

// The idea writer's bounds: how much history it reads and shows, and how long it may take.
const (
	RecentIdeas    = 100
	RecentDisliked = 10
	ShownNotes     = 2
	ShownSaved     = 12
	IdeaCharacters = 320
	LikeCharacters = 600
	loraCharacters = 1200
	// WriterWait bounds a card's ideas and its prompts together.
	WriterWait = 3 * time.Minute
	// SimilarPause is how long a Too Similar pass keeps its subject out of new ideas.
	SimilarPause = 14 * 24 * time.Hour
)

// layout finds a prompt asking for several pictures in one, and listed lines in one written as a
// list of moments or subjects.
var (
	layout = regexp.MustCompile(`(?i)\b(?:collages?|split[- ](?:screens?|frames?)|diptychs?|triptychs?|contact sheets?|photo ?strips?|storyboards?|comic (?:strips?|panels?)|mood ?boards?|(?:multi|multiple|several|two|three|four|six|nine) (?:panels?|images|photos|pictures)|(?:image|photo|picture) grids?|before[- ]and[- ]after (?:shots?|images?|photos?|pictures?|comparison))\b`)
	listed = regexp.MustCompile(`(?m)^\s*(?:[-*•]|\d+[.)])\s`)
)
