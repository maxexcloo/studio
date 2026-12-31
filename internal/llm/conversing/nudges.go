package conversing

import "regexp"

// Reviewed introduces the images tools returned, which the model sees once; ReviewedEarlier stands
// in for them afterwards.
const (
	Reviewed        = "The images the tools returned, in order."
	ReviewedEarlier = "The images the tools returned, which you have already seen."
)

// ClaimsResults reports whether a reply says it made or queued media, as "Here are 20 new ones".
// "Here are" alone opens plenty of plain answers, so it counts only before media.
var ClaimsResults = regexp.MustCompile(`(?i)\b(here(?:['’]s| are| is) (?:\d+|your|the|some)(?: [\w-]+)? (?:images?|pictures?|photos?|videos?|clips?|songs?|tracks?|ones|versions|variations)|i(?:['’]ve| have) (?:made|queued|generated|created)|(?:queued|generating|generated) (?:\d+|them|your|the))\b`).MatchString

// UnmadeNudge asks a model that claimed results without a tool call to make them.
const UnmadeNudge = "Your reply said you made or queued media, but no tool ran in it. Call the generation tool now to make what you described."

// BlankNudge asks once more for a reply that held neither text nor tool calls.
const BlankNudge = "Your last reply was empty. Reply to the person in text."

// ContinueNudge asks a resumed reply whose last message was cut off to finish from where it stopped.
const ContinueNudge = "Your last reply was cut off. Continue from where it stopped without repeating what you already wrote."
