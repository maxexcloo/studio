package asking

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

func TestWriteTakesOnlyTheCheckedAnswer(t *testing.T) {
	var model radiance.Model
	model.Capabilities.Reasoning, model.Capabilities.Grammar = true, true
	replies := []string{"I need craft prompt only. Should plan first: a keeper, a lamp, a storm.", `Plan done. {"prompt": "A keeper lights a lamp in a storm."}`}
	var asked []string
	ask := func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		ctx = Fit(ctx, model)
		if ReasoningEffort(ctx) != "none" || ReplyFormat(ctx) == nil {
			t.Errorf("a writer's model that reasons and offers JSON should answer without reasoning, in JSON")
		}
		asked = append(asked, messages[len(messages)-1].Content)
		return replies[len(asked)-1], nil
	}
	written, _, err := Write(t.Context(), []radiance.ChatMessage{{Role: "user", Content: "Write."}}, ask, func(w *struct{ Prompt string }) string {
		if w.Prompt == "" {
			return "Your reply had no prompt."
		}
		return ""
	})
	if err != nil || written.Prompt != "A keeper lights a lamp in a storm." || len(asked) != 2 || !strings.Contains(asked[1], "no JSON object") {
		t.Fatalf("a reply leading with planning should be asked again and only its prompt kept: %q %v %q", written.Prompt, err, asked)
	}

	_, _, err = Write(t.Context(), nil, func(context.Context, []radiance.ChatMessage) (string, error) { return replies[0], nil },
		func(*struct{ Prompt string }) string { return "" })
	if !errors.Is(err, ErrUnusable) {
		t.Fatalf("two replies without an answer should be unusable: %v", err)
	}
	if ctx := Fit(t.Context(), model); ReasoningEffort(ctx) != "" || ReplyFormat(ctx) != nil {
		t.Fatal("only a writer's calls should be fitted")
	}
}

func TestReplyJSONStripsThinkFencesAndProse(t *testing.T) {
	cases := []struct {
		name, reply, want string
	}{
		{"think with braces", `<think>Maybe {"prompt":"wrong"}</think>{"prompt":"right"}`, "right"},
		{"markdown fence with prose", "Sure {friend}:\n```json\n{\"prompt\":\"fenced\"}\n```\nDone {now}.", "fenced"},
		{"prose braces around json", `Note {style}: {"prompt":"clean {quoted}"} (adjust {later})`, "clean {quoted}"},
	}
	for _, tc := range cases {
		var out struct{ Prompt string }
		if err := ReplyJSON(tc.reply, &out); err != nil || out.Prompt != tc.want {
			t.Errorf("%s: got %q, %v; want %q", tc.name, out.Prompt, err, tc.want)
		}
	}
}

func TestFitAppliesCloudHintsWithoutBreakingLocalModels(t *testing.T) {
	cloudAlias := radiance.Model{ID: "cloud/deepseek-flash"}
	localPlain := radiance.Model{ID: "local-plain"}
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	_, _, err := Write(t.Context(), nil, func(ctx context.Context, _ []radiance.ChatMessage) (string, error) {
		c := FitTo(ctx, []radiance.Model{cloudAlias, localPlain}, cloudAlias.ID)
		if ReasoningEffort(c) != "none" || ReplyFormat(c) == nil {
			t.Errorf("cloud alias should get reasoning_effort=none and json_object format")
		}
		l := FitTo(ctx, []radiance.Model{cloudAlias, localPlain}, localPlain.ID)
		if ReasoningEffort(l) != "" || ReplyFormat(l) != nil {
			t.Errorf("local model without reasoning/grammar should not get forced hints")
		}
		_ = Fit(ctx, cloudAlias)
		return `{"prompt":"", "note":"a lighthouse keeper"}`, nil
	}, func(w *struct{ Prompt string }) string {
		if w.Prompt == "" {
			return "Your reply had no prompt."
		}
		return ""
	})
	if !errors.Is(err, ErrUnusable) {
		t.Fatalf("want ErrUnusable, got %v", err)
	}
	logged := logs.String()
	if !strings.Contains(logged, "cloud/deepseek-flash") || !strings.Contains(logged, "Your reply had no prompt.") {
		t.Fatalf("ErrUnusable log should include model and problem: %s", logged)
	}
	if strings.Contains(logged, "lighthouse") {
		t.Fatalf("ErrUnusable log should leave out the reply's text: %s", logged)
	}
}

// Studio's log says why a first reply was sent back, though the second is used: the words a check matched, but not
// an idea it quotes whole.
func TestASentBackReplyIsLoggedWithItsReason(t *testing.T) {
	for told, want := range map[string]string{
		`Your prompt used the phrase "random outfit"; state a concrete choice instead.`:                 "random outfit",
		"Your prompt passes over the idea; write it so it plainly shows this: A keeper winds the lamp.": "passes over the idea",
	} {
		var logs bytes.Buffer
		prev := slog.Default()
		slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
		tries := 0
		_, _, err := Write(WithJob(t.Context(), "ideas-prompt"), nil, func(_ context.Context, sent []radiance.ChatMessage) (string, error) {
			if tries++; tries == 2 && !strings.Contains(sent[len(sent)-1].Content, told) {
				t.Errorf("the writer was told %q", sent[len(sent)-1].Content)
			}
			return `{"prompt":"a lighthouse"}`, nil
		}, func(*struct{ Prompt string }) string {
			if tries == 1 {
				return told
			}
			return ""
		})
		slog.SetDefault(prev)
		line, _, _ := strings.Cut(logs.String(), "\n")
		if err != nil || !strings.Contains(line, "first reply was sent back") || !strings.Contains(line, "job=ideas-prompt") || !strings.Contains(line, want) || !strings.Contains(line, "fields=prompt length=25 cutShort=false") || strings.Contains(line, "lighthouse") || strings.Contains(line, "keeper") {
			t.Errorf("%v, logged %s", err, logs.String())
		}
	}
}

// A reply's shape is its fields' names and whether it ends early, with none of its words.
func TestShapeTellsNoneOfAReplysWords(t *testing.T) {
	t.Parallel()
	for reply, want := range map[string]struct {
		fields string
		cut    bool
	}{
		`{"prompt":"a {lamp}","overall_soundscape:":"b","unasked":[{"c":1}]}`: {"prompt,overall_soundscape:,unasked", false},
		"Sure {friend}:\n```json\n{\"prompt\":\"a\"}\n```":                    {"prompt", false},
		`{"prompt":"a","prompt":"b"}`:                                         {"prompt,prompt", false},
		`{"prompt":"a"} {"overall_soundscape":1}`:                             {"prompt | overall_soundscape", false},
		`{"A keeper winds the lamp":"a"}`:                                     {"?", false},
		"{\"summary\":\"a\",\"prompt\":\"b\nc\"}":                             {"summary,prompt", false},
		`{"summary":"a","prompt":"b`:                                          {"summary,prompt", true},
		`{"prompt":"a",`:                                                      {"prompt", true},
		`{"prompt":"a"`:                                                       {"prompt", true},
		"A keeper winds the lamp.":                                            {"", false},
	} {
		if fields, cut := shape(reply); fields != want.fields || cut != want.cut {
			t.Errorf("%s: got %q, cut short %v", reply, fields, cut)
		}
	}
}

func TestWritersNamesTheModelThatAnswered(t *testing.T) {
	t.Parallel()
	ctx, writers := WithWriters(t.Context())
	say := func(model string, replies ...string) {
		t.Helper()
		_, by, err := Write(ctx, nil, func(ctx context.Context, _ []radiance.ChatMessage) (string, error) {
			NoteWriter(ctx, "asked")
			NoteWriter(ctx, model)
			reply := replies[0]
			replies = replies[1:]
			return reply, nil
		}, func(*struct{ Text string }) string { return "" })
		if err != nil {
			t.Fatal(err)
		}
		if by != model {
			t.Errorf("the answer was by %q, not %q", by, model)
		}
	}
	say("first", `{"text":"a"}`)
	say("second", "no answer", `{"text":"b"}`)
	say("first", `{"text":"c"}`)
	if got := writers.All(); len(got) != 2 || got[0] != "first" || got[1] != "second" {
		t.Errorf("the calls were answered by %v", got)
	}
}

type usableAnswer struct{ Prompt string }

func (usableAnswer) Usable() bool { return true }

// A first answer good enough to use is used where time runs out on the second, but not for a caller who
// has gone.
func TestWriteKeepsAUsableAnswerPastItsDeadline(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		limit func(context.Context) (context.Context, context.CancelFunc)
		want  error
	}{
		"out of time": {func(ctx context.Context) (context.Context, context.CancelFunc) {
			return context.WithTimeout(ctx, 20*time.Millisecond)
		}, nil},
		"called off": {func(ctx context.Context) (context.Context, context.CancelFunc) {
			ctx, cancel := context.WithCancel(ctx)
			time.AfterFunc(20*time.Millisecond, cancel)
			return ctx, cancel
		}, context.Canceled},
	} {
		ctx, cancel := c.limit(t.Context())
		asks := 0
		got, _, err := Write(ctx, nil, func(ctx context.Context, _ []radiance.ChatMessage) (string, error) {
			if asks++; asks == 1 {
				return `{"prompt":"a gull"}`, nil
			}
			<-ctx.Done()
			return "", ctx.Err()
		}, func(*usableAnswer) string { return "Try again." })
		cancel()
		if !errors.Is(err, c.want) || c.want == nil && got.Prompt != "a gull" || asks != 2 {
			t.Errorf("%s: %q, %v after %d asks", name, got.Prompt, err, asks)
		}
	}
}
