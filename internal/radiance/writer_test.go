package radiance

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestWriteTakesOnlyTheCheckedAnswer(t *testing.T) {
	var model Model
	model.Capabilities.Reasoning, model.Capabilities.Grammar = true, true
	replies := []string{"I need craft prompt only. Should plan first: a keeper, a lamp, a storm.", `Plan done. {"prompt": "A keeper lights a lamp in a storm."}`}
	var asked []string
	ask := func(ctx context.Context, messages []ChatMessage) (string, error) {
		ctx = Fit(ctx, model)
		if ReasoningEffort(ctx) != "none" || ReplyFormat(ctx) == nil {
			t.Errorf("a writer's model that reasons and offers JSON should answer without reasoning, in JSON")
		}
		asked = append(asked, messages[len(messages)-1].Content)
		return replies[len(asked)-1], nil
	}
	written, err := Write(t.Context(), []ChatMessage{{Role: "user", Content: "Write."}}, ask, func(w *struct{ Prompt string }) string {
		if w.Prompt == "" {
			return "Your reply had no prompt."
		}
		return ""
	})
	if err != nil || written.Prompt != "A keeper lights a lamp in a storm." || len(asked) != 2 || !strings.Contains(asked[1], "no JSON object") {
		t.Fatalf("a reply leading with planning should be asked again and only its prompt kept: %q %v %q", written.Prompt, err, asked)
	}

	_, err = Write(t.Context(), nil, func(context.Context, []ChatMessage) (string, error) { return replies[0], nil },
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
	cloudAlias := Model{ID: "cloud/deepseek-flash"}
	localPlain := Model{ID: "local-plain"}
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	_, err := Write(t.Context(), nil, func(ctx context.Context, _ []ChatMessage) (string, error) {
		c := FitTo(ctx, []Model{cloudAlias, localPlain}, cloudAlias.ID)
		if ReasoningEffort(c) != "none" || ReplyFormat(c) == nil {
			t.Errorf("cloud alias should get reasoning_effort=none and json_object format")
		}
		l := FitTo(ctx, []Model{cloudAlias, localPlain}, localPlain.ID)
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

func TestGatewayErrorsAttributionAndBillingSanitisation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(402)
		fmt.Fprint(w, `{"error":{"message":"Your team has used all available credits. Top up at https://console.example.test/billing"}}`)
	}))
	defer server.Close()
	gw := NewGateway(server.URL, "key")
	_, err := Ask(t.Context(), gw, "cloud/deepseek-flash", []ChatMessage{{Role: "user", Content: "hi"}}, nil, nil)
	if err == nil {
		t.Fatal("expected error")
	}
	msg := err.Error()
	if strings.Contains(msg, "Radiance") || strings.Contains(msg, "console.example.test") {
		t.Fatalf("gateway billing error misattributed or leaked URL: %q", msg)
	}
	if !strings.Contains(msg, "Cloud gateway returned HTTP 402") {
		t.Fatalf("expected Cloud gateway attribution, got %q", msg)
	}
}

func TestModelsCacheInvalidatesOnFleetWriteAndParsesCardFields(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			n := hits.Add(1)
			fmt.Fprintf(w, `{"object":"list","data":[{"id":"m-%d","state":"resident","capabilities":{"image_generation":true,"image_guidance_off":1.0,"image_rebalance":[false,true,"legacy","balanced"],"video_latent_upscale_max":2.0,"video_upscale_refine_steps":3}}]}`, n)
			return
		}
		w.WriteHeader(200)
		fmt.Fprint(w, `{}`)
	}))
	defer server.Close()
	c := New(server.URL, "key")
	c.ModelsTTL = time.Minute
	first, err := c.Models(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	second, err := c.Models(t.Context())
	if err != nil || string(first) != string(second) || hits.Load() != 1 {
		t.Fatalf("expected cached /v1/models hit, hits=%d", hits.Load())
	}
	var parsed struct{ Data []Model }
	if err := json.Unmarshal(first, &parsed); err != nil || len(parsed.Data) != 1 {
		t.Fatalf("unmarshal models: %v", err)
	}
	caps := parsed.Data[0].Capabilities
	if caps.ImageGuidanceOff == nil || *caps.ImageGuidanceOff != 1.0 || len(caps.ImageRebalance) != 4 ||
		caps.VideoLatentUpscaleMax != 2.0 || caps.VideoUpscaleRefineSteps != 3 {
		t.Fatalf("new card fields not parsed: %+v", caps)
	}
	if err := c.Reload(t.Context()); err != nil {
		t.Fatal(err)
	}
	third, err := c.Models(t.Context())
	if err != nil || string(third) == string(first) || hits.Load() != 2 {
		t.Fatalf("expected /v1/models refresh after Reload, hits=%d", hits.Load())
	}
}

func TestWritersNamesTheModelThatAnswered(t *testing.T) {
	t.Parallel()
	ctx, outer := WithWriters(t.Context())
	say := func(ctx context.Context, model string, replies ...string) {
		t.Helper()
		if _, err := Write(ctx, nil, func(ctx context.Context, _ []ChatMessage) (string, error) {
			noteWriterModel(ctx, "asked")
			noteWriterModel(ctx, model)
			reply := replies[0]
			replies = replies[1:]
			return reply, nil
		}, func(*struct{ Text string }) string { return "" }); err != nil {
			t.Fatal(err)
		}
	}
	say(ctx, "first", `{"text":"a"}`)
	inner, writers := WithWriters(ctx)
	say(inner, "second", "no answer", `{"text":"b"}`)
	if got := writers.All(); len(got) != 1 || got[0] != "second" || writers.Last() != "second" {
		t.Errorf("the second call was answered by %v", got)
	}
	if got := outer.All(); len(got) != 2 || got[0] != "first" || got[1] != "second" {
		t.Errorf("both calls were answered by %v", got)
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
		got, err := Write(ctx, nil, func(ctx context.Context, _ []ChatMessage) (string, error) {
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
