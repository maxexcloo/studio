package cloud

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A censored model's refusal retries once on its uncensored version, only where the account may
// use one; a streamed reply, already shown, doesn't.
func TestRefusedRequestsRetryUncensored(t *testing.T) {
	var refusal string
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			fmt.Fprint(w, `{"data":[{"id":"cloud/writer"},{"id":"cloud/writer-uncensored"}]}`)
			return
		}
		var body struct {
			Model  string `json:"model"`
			Stream bool   `json:"stream"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		text := refusal
		if body.Model == "cloud/writer-uncensored" {
			text = `{"text":"written"}`
		}
		if body.Stream {
			reply, _ := json.Marshal(text)
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%s},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", reply)
			return
		}
		reply, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": text}}}})
		w.Write(reply)
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	cloud, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	messages := []radiance.ChatMessage{{Role: "user", Content: "Write it"}}
	allowed := asking.WithUncensored(t.Context(), true)
	for _, refusal = range []string{"I'm sorry, but I can't help with that.", `{"title":"A Study","prompt":"I'm sorry, but I can't help with that."}`} {
		if got, err := cloud.Chat(allowed, "cloud/writer", messages); err != nil || got != `{"text":"written"}` {
			t.Errorf("a refusal should retry uncensored: %q %v", got, err)
		}
		if got, err := cloud.Converse(allowed, "cloud/writer", messages, nil, nil); err != nil || got.Content != `{"text":"written"}` {
			t.Errorf("an unstreamed refusal should retry uncensored: %q %v", got.Content, err)
		}
		if got, _ := cloud.Chat(t.Context(), "cloud/writer", messages); got == `{"text":"written"}` {
			t.Error("an account without Uncensored Models should keep the refusal")
		}
		if got, _ := cloud.Converse(allowed, "cloud/writer", messages, nil, func(string) {}); got.Content == `{"text":"written"}` {
			t.Error("a streamed reply should not retry")
		}
	}
}

// A model that refuses a reasoning effort answers without one, and isn't asked with it again.
func TestRefusedEffortAnswersWithoutOne(t *testing.T) {
	var efforts []string
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			fmt.Fprint(w, `{"data":[{"id":"cloud/named"},{"id":"cloud/plain"},{"id":"cloud/streams"},{"id":"cloud/thinker"}]}`)
			return
		}
		var body struct {
			Model  string
			Effort string `json:"reasoning_effort"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		efforts = append(efforts, body.Effort)
		if body.Effort != "" && body.Model == "cloud/plain" {
			http.Error(w, `{"error":{"message":"Unsupported parameter"}}`, http.StatusBadRequest)
			return
		}
		if body.Effort != "" && body.Model == "cloud/named" {
			http.Error(w, `{"error":{"message":"Unsupported parameter: reasoning_effort"}}`, http.StatusBadRequest)
			return
		}
		if body.Effort != "" && body.Model == "cloud/streams" {
			fmt.Fprint(w, "data: {\"error\":{\"message\":\"reasoning_effort is not supported\"}}\n\n")
			return
		}
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	cloud, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	if models, err := cloud.Models(t.Context()); err != nil || len(models) != 4 || !models[0].Capabilities.Reasoning {
		t.Fatalf("a cloud chat model should offer Thinking: %+v %v", models, err)
	}
	for model, want := range map[string][]string{"cloud/named": {"low", "", ""}, "cloud/plain": {"low", "", ""}, "cloud/streams": {"low", "", ""}, "cloud/thinker": {"low", "low"}} {
		efforts = nil
		for range 2 {
			got, err := cloud.Converse(asking.WithReasoningEffort(t.Context(), "low"), model, []radiance.ChatMessage{{Role: "user", Content: "Hi"}}, nil, func(string) {})
			if err != nil || got.Content != "Hello" {
				t.Errorf("%s: %q %v", model, got.Content, err)
			}
		}
		if !slices.Equal(efforts, want) {
			t.Errorf("%s was asked with efforts %q, want %q", model, efforts, want)
		}
	}
}

// A model that can't turn thinking off is asked at low, once found out by either way of asking, with room for the
// thinking. That is never taken for a refusal of what was asked, so its uncensored version isn't.
func TestAModelThatMustThinkIsAskedAtLow(t *testing.T) {
	type request struct {
		Model, Effort string
		Max           int
	}
	for name, refusal := range map[string]string{
		"by name":    "reasoning_effort must be one of low, high, max",
		"by value":   "Unsupported value: 'none'. Supported values are: 'low', 'high' and 'max'.",
		"as content": "reasoning content cannot be disabled for this model",
	} {
		var sent []request
		gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet {
				fmt.Fprint(w, `{"data":[{"id":"cloud/writer"},{"id":"cloud/writer-uncensored"}]}`)
				return
			}
			var body struct {
				Model  string
				Stream bool
				Effort string `json:"reasoning_effort"`
				Max    int    `json:"max_tokens"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			sent = append(sent, request{body.Model, body.Effort, body.Max})
			if !slices.Contains([]string{"low", "high", "max"}, body.Effort) {
				w.WriteHeader(http.StatusBadRequest)
				fmt.Fprintf(w, `{"error":{"message":%q}}`, refusal)
				return
			}
			if body.Stream {
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
				return
			}
			fmt.Fprint(w, `{"choices":[{"message":{"content":"Hello"}}]}`)
		}))
		defer gateway.Close()
		t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
		messages := []radiance.ChatMessage{{Role: "user", Content: "Write it"}}
		ctx := asking.WithUncensored(asking.WithJob(t.Context(), "run-name"), true)
		whole := func(cloud *plugin.Cloud, ctx context.Context) error {
			_, err := cloud.Chat(ctx, "cloud/writer", messages)
			return err
		}
		streamed := func(cloud *plugin.Cloud, ctx context.Context) error {
			_, err := cloud.Converse(ctx, "cloud/writer", messages, nil, nil)
			return err
		}
		for way, ask := range map[string]func(*plugin.Cloud, context.Context) error{"whole": whole, "streamed": streamed} {
			cloud, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
			if err != nil {
				t.Fatal(err)
			}
			sent = nil
			none := asking.WithReasoningEffort(ctx, "none")
			for _, ask := range []func(*plugin.Cloud, context.Context) error{ask, whole, streamed} {
				if err := ask(cloud, none); err != nil {
					t.Fatalf("%s, %s: %v", name, way, err)
				}
			}
			var efforts []string
			for _, r := range sent {
				efforts = append(efforts, r.Effort)
				if r.Model != "cloud/writer" {
					t.Errorf("%s, %s: %s was asked", name, way, r.Model)
				}
			}
			if !slices.Equal(efforts, []string{"none", "low", "low", "low"}) {
				t.Errorf("%s, %s: asked at %q", name, way, efforts)
			}
			if way == "whole" && (sent[0].Max != 300 || sent[1].Max != 2300) {
				t.Errorf("%s: capped at %d, then %d", name, sent[0].Max, sent[1].Max)
			}
			// A level it doesn't have gives way to the next below it.
			sent = nil
			if err := whole(cloud, asking.WithReasoningEffort(ctx, "medium")); err != nil || len(sent) != 2 || sent[1].Effort != "low" {
				t.Errorf("%s, %s: a level it lacks: %v, %+v", name, way, err, sent)
			}
			if got := cloud.Instead("cloud/writer"); got["medium"] != "low" || got["off"] != "low" {
				t.Errorf("%s, %s: asked instead: %v", name, way, got)
			}
		}
	}
	if namesEffort(&radiance.HTTPError{Status: 400, Message: "Refused by our content policy, which we make every effort to apply"}) {
		t.Error("a refusal of what was asked was taken for one of its effort")
	}
}

// A request refused for anything but its effort is asked once, by either way of asking.
func TestAnotherFaultIsNotTakenForTheEffort(t *testing.T) {
	asked := 0
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			fmt.Fprint(w, `{"data":[{"id":"cloud/writer"}]}`)
			return
		}
		asked++
		w.WriteHeader(http.StatusBadRequest)
		fmt.Fprint(w, `{"error":{"message":"This model's maximum context length is 8192 tokens"}}`)
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	cloud, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, messages := asking.WithReasoningEffort(t.Context(), "none"), []radiance.ChatMessage{{Role: "user", Content: "Write it"}}
	if _, err := cloud.Chat(ctx, "cloud/writer", messages); err == nil || asked != 1 {
		t.Errorf("whole: %v after %d requests", err, asked)
	}
	asked = 0
	if _, err := cloud.Converse(ctx, "cloud/writer", messages, nil, nil); err == nil || asked != 1 {
		t.Errorf("streamed: %v after %d requests", err, asked)
	}
}

func TestARefusedEffortGivesWayToTheNextBelow(t *testing.T) {
	t.Parallel()
	for effort, want := range map[string][]string{
		"max": {"xhigh", "high", "medium", "low", ""}, "medium": {"low", ""}, "low": {""}, "minimal": {"low", ""}, "none": {"low", ""},
	} {
		if got := insteadOf(effort); !slices.Equal(got, want) {
			t.Errorf("%s: %q, want %q", effort, got, want)
		}
	}
}
