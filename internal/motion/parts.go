package motion

import (
	"regexp"
	"strings"

	"github.com/maxexcloo/studio/internal/store/models"
)

// Parts are the parts of a clip its request already decides, which an idea leaves alone.
// Silent is speech decided by ruling it out, and Mood one taken from the opening
// picture itself.
type Parts struct{ Events, Camera, Speech, Silent, Mood bool }

// With is the parts either decides.
func (p Parts) With(other Parts) Parts {
	return Parts{p.Events || other.Events, p.Camera || other.Camera, p.Speech || other.Speech, p.Silent || other.Silent, p.Mood || other.Mood}
}

// Settle adds what a template or modifier decides to the brief. Applied in turn, a later one's word
// on speech replaces an earlier one's.
func (b *Brief) Settle(parts Parts, talk bool) {
	if parts.Speech {
		b.Talk, b.Decided.Silent = talk, false
	}
	b.Decided = b.Decided.With(parts)
}

const moveWords = `(?:push(?:es|ing)?|pull(?:s|ing)?)[- ](?:in|out|back)|(?:whip[- ])?pan(?:s|ning)?|tilt(?:s|ing)? (?:up|down)|track(?:s|ing)(?: shot)?|truck(?:s|ing) (?:left|right)|orbit(?:s|ing)?|crane(?:s|d)?(?: shot| up| down)|handheld|hand-held|steadicam|(?:crash )?zoom(?:s|ing)?|doll(?:y|ies|ying)|drone|rack focus|point[- ]of[- ]view|pov|locked[- ]off|static (?:camera|shot|frame)`

var (
	cameraAsk = regexp.MustCompile(`(?i)\b(?:camera|` + moveWords + `)\b`)
	// cameraOnly is a sentence that only directs the camera.
	cameraOnly = regexp.MustCompile(`(?i)^\W*(?:(?:a|an|the|with|use|make|do|one|slow|slowly|fast|quick|quickly|steady|gentle|smooth|smoothly|brisk|close|low|high|wide)\s+)*(?:camera|` + moveWords + `)\b`)
	// cutOnly is one that only says how it is cut.
	cutOnly   = regexp.MustCompile(`(?i)^\W*(?:(?:in|as|with|use|make|it|a|the|an|quick|hard|jump|fast|several|two|three|short) )*(?:cuts?(?: (?:to|once|twice|between|back)\b|\W*$)|shots?\b|no cuts|one (?:continuous )?(?:shot|take)|single[- ]take|unbroken (?:shot|take))`)
	speechAsk = regexp.MustCompile(`(?i)\b(?:say(?:s|ing)?|speak(?:s|ing)?|talk(?:s|ing)?|tell(?:s|ing)?|ask(?:s|ing)?|whisper(?:s|ing)?|shout(?:s|ing)?|yell(?:s|ing)?|argu(?:e|es|ing)|chat(?:s|ting)?|repl(?:y|ies)|sing(?:s|ing)?|dialogue|conversation|speech|spoken|silent(?:ly)?|silence|wordless(?:ly)?)\b|["“]`)
	silentAsk = regexp.MustCompile(`(?i)\b(?:(?:no|without)(?: \w+)? (?:talk(?:ing)?|speaking|speech|dialogue|conversation|words)|says? nothing|silent(?:ly)?|in silence|wordless(?:ly)?)\b|\b(?:nobody|no one|never) (?:speaks?|talks?|says anything)\s*(?:$|[.,:;!\n])`)
	refusal   = regexp.MustCompile(`(?i)^\W*(?:(?:and|with) )?(?:no|without|nobody|never)\b`)
	sentences = regexp.MustCompile(`[.!?\n;]+`)
)

// Named are the parts words name themselves: a camera move, speech or its absence, and events in
// any sentence that does more than direct the camera.
func Named(words string) Parts {
	parts := Parts{Camera: cameraAsk.MatchString(words), Speech: speechAsk.MatchString(words), Silent: silentAsk.MatchString(words)}
	parts.Speech = parts.Speech || parts.Silent
	for _, sentence := range sentences.Split(words, -1) {
		// A camera direction runs to the end of its sentence, a cut or a refusal to the next comma.
		for clause := range strings.SplitSeq(sentence, ",") {
			if cameraOnly.MatchString(clause) {
				break
			}
			if strings.TrimSpace(clause) != "" && !cutOnly.MatchString(clause) && !refusal.MatchString(clause) {
				parts.Events = true
			}
		}
	}
	return parts
}

// cutSeconds is the length from which a clip may cut.
const cutSeconds = 8

// Cuts reports whether a clip that opens on a picture may cut once to a new angle by itself: only
// where its model holds its people and place across a cut.
func Cuts(p models.Prompting, seconds float64) bool { return p.Cuts && seconds >= cutSeconds }
