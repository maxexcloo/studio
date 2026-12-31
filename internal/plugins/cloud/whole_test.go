package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A reply nobody watches is whole, refused or an error, by either way of asking: one cut short is asked for again
// once with twice the room, and one its provider's filter stopped goes to the uncensored version. One somebody
// watched stays as it came.
func TestAReplyNobodyWatchesIsWhole(t *testing.T) {
	type asked struct {
		Model, Effort string
		Cap           int
	}
	type answer struct{ content, finish string }
	const words = "A lighthouse at"
	for name, c := range map[string]struct {
		job     string
		answers []answer
		want    string
		err     error
		// sent is what the gateway is asked, and streamed what it is where that differs.
		sent, streamed []asked
	}{
		"whole":                {"run-name", []answer{{words, "stop"}}, words, nil, []asked{{"cloud/writer", "none", 300}}, nil},
		"unsaid":               {"run-name", []answer{{words, ""}}, words, nil, []asked{{"cloud/writer", "none", 300}}, []asked{}},
		"cut once":             {"run-name", []answer{{words, "length"}, {words + " dusk.", "stop"}}, words + " dusk.", nil, []asked{{"cloud/writer", "none", 300}, {"cloud/writer", "none", 600}}, nil},
		"cut twice":            {"run-name", []answer{{words, "length"}, {words, "length"}}, "", asking.ErrCutShort, []asked{{"cloud/writer", "none", 300}, {"cloud/writer", "none", 600}}, nil},
		"no cap":               {"title", []answer{{words, "length"}, {words, "stop"}}, words, nil, []asked{{"cloud/writer", "none", 0}, {"cloud/writer", "none", 8192}}, []asked{{"cloud/writer", "none", 4096}, {"cloud/writer", "none", 8192}}},
		"thought":              {"run-name", []answer{{"", "length"}, {words, "stop"}}, words, nil, []asked{{"cloud/writer", "none", 300}, {"cloud/writer", "low", 2300}}, nil},
		"thought, then a word": {"run-name", []answer{{"<think>Hm.</think>A", "length"}, {words, "stop"}}, words, nil, []asked{{"cloud/writer", "none", 300}, {"cloud/writer", "low", 2300}}, nil},
		"thought, then cut":    {"run-name", []answer{{"", "length"}, {words, "length"}, {words, "stop"}}, words, nil, []asked{{"cloud/writer", "none", 300}, {"cloud/writer", "low", 2300}, {"cloud/writer", "low", 4600}}, nil},
		"whole JSON":           {"run-name", []answer{{`{"title":"Dusk"}`, "length"}}, `{"title":"Dusk"}`, nil, []asked{{"cloud/writer", "none", 300}}, nil},
		"half JSON":            {"run-name", []answer{{`{"title":"Du`, "length"}, {`{"title":"Dusk"}`, "stop"}}, `{"title":"Dusk"}`, nil, []asked{{"cloud/writer", "none", 300}, {"cloud/writer", "none", 600}}, nil},
		"dropped":              {"run-name", []answer{{words, "network_error"}, {words, "stop"}}, words, nil, []asked{{"cloud/writer", "none", 300}, {"cloud/writer", "none", 600}}, nil},
		"filtered":             {"run-name", []answer{{"", "content_filter"}, {words, "stop"}}, words, nil, []asked{{"cloud/writer", "none", 300}, {"cloud/writer-uncensored", "none", 300}}, nil},
		"sensitive":            {"run-name", []answer{{"", "sensitive"}, {words, "stop"}}, words, nil, []asked{{"cloud/writer", "none", 300}, {"cloud/writer-uncensored", "none", 300}}, nil},
		"both filter":          {"run-name", []answer{{"", "sensitive"}, {"", "content_filter"}}, "", radiance.ErrRefused, []asked{{"cloud/writer", "none", 300}, {"cloud/writer-uncensored", "none", 300}}, nil},
	} {
		for _, way := range []string{"whole", "streamed"} {
			if way == "streamed" && c.streamed != nil && len(c.streamed) == 0 {
				continue
			}
			var sent []asked
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodGet {
					fmt.Fprint(w, `{"data":[{"id":"cloud/writer"},{"id":"cloud/writer-uncensored"}]}`)
					return
				}
				var body struct {
					Model      string
					Stream     bool
					Effort     string `json:"reasoning_effort"`
					Max        int    `json:"max_tokens"`
					Completion int    `json:"max_completion_tokens"`
				}
				_ = json.NewDecoder(r.Body).Decode(&body)
				if len(sent) == len(c.answers) {
					t.Errorf("%s, %s: asked again after %+v", name, way, sent)
					w.WriteHeader(http.StatusTeapot)
					return
				}
				a := c.answers[len(sent)]
				sent = append(sent, asked{body.Model, body.Effort, body.Max + body.Completion})
				if body.Stream {
					fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%q},\"finish_reason\":%q}]}\n\ndata: [DONE]\n\n", a.content, a.finish)
					return
				}
				fmt.Fprintf(w, `{"choices":[{"message":{"content":%q},"finish_reason":%q}]}`, a.content, a.finish)
			}))
			t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
			cloud, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
			if err != nil {
				t.Fatal(err)
			}
			messages := []radiance.ChatMessage{{Role: "user", Content: "Write it"}}
			ctx := asking.WithReasoningEffort(asking.WithUncensored(asking.WithJob(t.Context(), c.job), true), "none")
			want, got := c.sent, ""
			if way == "whole" {
				got, err = cloud.Chat(ctx, "cloud/writer", messages)
			} else {
				if c.streamed != nil {
					want = c.streamed
				}
				var reply radiance.ChatMessage
				reply, err = cloud.Converse(ctx, "cloud/writer", messages, nil, nil)
				got = reply.Content
			}
			gateway.Close()
			if !errors.Is(err, c.err) || err == nil && got != c.want {
				t.Errorf("%s, %s: %q %v, want %q %v", name, way, got, err, c.want, c.err)
			}
			if !reflect.DeepEqual(sent, want) {
				t.Errorf("%s, %s: asked %+v, want %+v", name, way, sent, want)
			}
		}
	}
	if !errors.Is(asking.ErrCutShort, asking.ErrUnusable) {
		t.Error("a reply cut short should be as unusable as any other")
	}
}

// A model that only thinks, without a word, is asked at low from then on by either way of asking, and a reply
// somebody watched come is theirs as it is.
func TestThinkingIsRememberedAndAWatchedReplyIsLeft(t *testing.T) {
	var efforts []string
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			fmt.Fprint(w, `{"data":[{"id":"cloud/writer"}]}`)
			return
		}
		var body struct {
			Stream bool
			Effort string `json:"reasoning_effort"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		efforts = append(efforts, body.Effort)
		content, finish := "Half", "length"
		if body.Effort == "none" {
			content = ""
		} else if body.Effort == "low" {
			finish = "stop"
		}
		if body.Stream {
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%q},\"finish_reason\":%q}]}\n\ndata: [DONE]\n\n", content, finish)
			return
		}
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q},"finish_reason":%q}]}`, content, finish)
	}))
	defer gateway.Close()
	t.Setenv("STUDIO_TEST_CHAT_KEY", "key")
	messages := []radiance.ChatMessage{{Role: "user", Content: "Write it"}}
	cloud, _, err := chatGateway{URL: gateway.URL, KeyEnv: "STUDIO_TEST_CHAT_KEY"}.cloud(nil)
	if err != nil {
		t.Fatal(err)
	}
	none := asking.WithReasoningEffort(t.Context(), "none")
	for _, ask := range []func(*plugin.Cloud, context.Context) error{
		func(cloud *plugin.Cloud, ctx context.Context) error {
			_, err := cloud.Chat(ctx, "cloud/writer", messages)
			return err
		},
		func(cloud *plugin.Cloud, ctx context.Context) error {
			_, err := cloud.Converse(ctx, "cloud/writer", messages, nil, nil)
			return err
		},
	} {
		if err := ask(cloud, none); err != nil {
			t.Fatal(err)
		}
	}
	if got := strings.Join(efforts, " "); got != "none low low" {
		t.Errorf("asked at %q", got)
	}
	efforts = nil
	reply, err := cloud.Converse(t.Context(), "cloud/writer", messages, nil, func(string) {})
	if err != nil || reply.Content != "Half" || len(efforts) != 1 {
		t.Errorf("a watched reply: %q %v after %d requests", reply.Content, err, len(efforts))
	}
}
