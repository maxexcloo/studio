package assistant

import (
	"cmp"
	"encoding/json"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/llm/asking"
)

// writerCase is a prompt the writer works on, with a recorded reply that follows its rules and one
// that breaks the ones named.
type writerCase struct {
	Name        string   `json:"name"`
	Prompt      string   `json:"prompt"`
	Before      string   `json:"before"`
	BeforeFails []string `json:"beforeFails"`
	After       string   `json:"after"`
	// Keep is what a rewrite must still say and MaxWords its budget, when the prompt was detailed.
	Keep     []string `json:"keep"`
	MaxWords int      `json:"maxWords"`
	// Avoid is what the prompt asks for, which a negative never lists, and Include what it should.
	Avoid   []string `json:"avoid"`
	Include []string `json:"include"`
	// Candidates are the LoRAs offered, Expected the ones a reply should pick, Forbidden the
	// ones it shouldn't and Strengths the strengths their Library records give.
	Candidates []string           `json:"candidates"`
	Expected   []string           `json:"expected"`
	Forbidden  []string           `json:"forbidden"`
	Strengths  map[string]float64 `json:"strengths"`
}

var (
	quotation   = regexp.MustCompile(`"[^"]*"|“[^”]*”`)
	preamble    = regexp.MustCompile(`(?i)^(here('s| is)|sure|certainly|rewritten prompt)\b`)
	nonAmerican = regexp.MustCompile(`(?i)\b\w*(colour|grey|centre|favour|jewell|cosy|harbour|armour|theatre|metre)\w*`)
)

// writerText is the text of a recorded reply as the writer reads it, or "" when it can't.
func writerText(reply string) string {
	var parsed struct{ Text string }
	if asking.ReplyJSON(reply, &parsed) != nil {
		return ""
	}
	return strings.TrimSpace(parsed.Text)
}

func missing(text string, words []string) bool {
	return slices.ContainsFunc(words, func(word string) bool { return !strings.Contains(strings.ToLower(text), word) })
}

// checkRewrite names the rules a rewritten prompt breaks: a readable reply, a real rewrite without
// a preamble, everything asked for kept, quoted text as written, American spelling and length.
func checkRewrite(c writerCase, reply string) []string {
	text := writerText(reply)
	if text == "" {
		return []string{"unreadable"}
	}
	var failed []string
	fail := func(check string, bad bool) {
		if bad {
			failed = append(failed, check)
		}
	}
	fail("unchanged", strings.EqualFold(text, strings.TrimSpace(c.Prompt)))
	fail("preamble", preamble.MatchString(text))
	fail("dropped", missing(text, c.Keep))
	fail("quote", slices.ContainsFunc(quotation.FindAllString(c.Prompt, -1), func(quote string) bool { return !strings.Contains(text, quote) }))
	fail("spelling", nonAmerican.MatchString(text))
	fail("length", c.MaxWords > 0 && len(strings.Fields(text)) > c.MaxWords)
	return failed
}

// checkNegative names the rules a negative prompt breaks: a readable reply, nothing the prompt
// asks for, the traits it should list, a comma-separated list and at most 40 words.
func checkNegative(c writerCase, reply string) []string {
	text := writerText(reply)
	if text == "" {
		return []string{"unreadable"}
	}
	var failed []string
	fail := func(check string, bad bool) {
		if bad {
			failed = append(failed, check)
		}
	}
	lower := strings.ToLower(text)
	fail("subject", slices.ContainsFunc(c.Avoid, func(word string) bool { return strings.Contains(lower, word) }))
	fail("missing", missing(text, c.Include))
	fail("list", !strings.Contains(text, ",") || strings.Contains(text, "."))
	fail("length", len(strings.Fields(text)) > 40)
	return failed
}

// checkLoRAs names what the LoRAs kept from a reply get wrong: a readable reply, the ones the
// prompt calls for, none it doesn't and strengths a model takes.
func checkLoRAs(c writerCase, reply string) []string {
	var parsed struct{ LoRAs []LoraPick }
	if asking.ReplyJSON(reply, &parsed) != nil {
		return []string{"unreadable"}
	}
	picks := loraPicks(c.Candidates, parsed.LoRAs, func(name string) loras.LoRA { return loras.LoRA{Strength: c.Strengths[name]} })
	var failed []string
	fail := func(check string, bad bool) {
		if bad {
			failed = append(failed, check)
		}
	}
	picked := func(name string) bool {
		return slices.ContainsFunc(picks, func(p LoraPick) bool { return p.Name == name })
	}
	fail("missing", slices.ContainsFunc(c.Expected, func(name string) bool { return !picked(name) }))
	fail("forbidden", slices.ContainsFunc(c.Forbidden, picked))
	fail("strength", slices.ContainsFunc(picks, func(p LoraPick) bool {
		return p.Strength <= 0 || p.Strength > 2 || p.Strength != cmp.Or(c.Strengths[p.Name], p.Strength)
	}))
	return failed
}

func TestWriterChecksScoreExamples(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile("testdata/writer_examples.json")
	if err != nil {
		t.Fatal(err)
	}
	var examples map[string][]writerCase
	if err := json.Unmarshal(data, &examples); err != nil {
		t.Fatal(err)
	}
	checks := map[string]func(writerCase, string) []string{"rewrite": checkRewrite, "negative": checkNegative, "loras": checkLoRAs}
	for kind, check := range checks {
		if len(examples[kind]) == 0 {
			t.Errorf("no %s examples", kind)
		}
		for _, e := range examples[kind] {
			if failed := check(e, e.After); failed != nil {
				t.Errorf("%s %s after fails %v", kind, e.Name, failed)
			}
			if failed := check(e, e.Before); !slices.Equal(failed, e.BeforeFails) {
				t.Errorf("%s %s before fails %v, want %v", kind, e.Name, failed, e.BeforeFails)
			}
		}
	}
}

func TestASuggestedLoRARunsAtFullStrengthUnlessGivenOne(t *testing.T) {
	t.Parallel()
	known := func(name string) loras.LoRA {
		return map[string]loras.LoRA{"saved": {Strength: 0.6}, "narrow": {StrengthRange: []float64{0, 0.5}}}[name]
	}
	for _, c := range []struct {
		name        string
		reply, want float64
	}{{"saved", 0.9, 0.6}, {"bare", 0.7, 0.7}, {"bare", 0, 1}, {"bare", 9, 1}, {"narrow", 0.9, 0.5}} {
		picks := loraPicks([]string{c.name}, []LoraPick{{Name: c.name, Strength: c.reply}}, known)
		if len(picks) != 1 || picks[0].Strength != c.want {
			t.Errorf("%s asked at %v = %+v, want %v", c.name, c.reply, picks, c.want)
		}
	}
}
