package radiancefake_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestFakeRadianceMediaProtocol(t *testing.T) {
	server := httptest.NewServer(radiancefake.New())
	defer server.Close()
	client := radiance.New(server.URL, "local-fixture")
	ctx := t.Context()

	catalogue, err := client.Models(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var models struct {
		Data []struct {
			ID           string
			Capabilities map[string]any
		}
	}
	if err := json.Unmarshal(catalogue, &models); err != nil || len(models.Data) != 19 || models.Data[4].Capabilities["embedding"] != true {
		t.Fatalf("catalogue: %s %v", catalogue, err)
	}
	for _, route := range []struct{ path, prefix string }{{"generations", "image_generation"}, {"edits", "image_edit"}} {
		body := fmt.Appendf(nil, `{"model":%q,"stream":true,"n":2,"partial_images":1,"seed":23}`, radiancefake.ImageModel)
		var events []radiance.Image
		err := client.Images(ctx, route.path, body, func(image radiance.Image) error {
			events = append(events, image)
			return nil
		})
		if err != nil || len(events) != 4 {
			t.Fatalf("%s events: %d %v", route.path, len(events), err)
		}
		// Both images' previews come first, as Radiance renders them as one batch.
		for i, image := range events {
			if image.Index != i%2 || image.Base64 == "" || image.Size != "64x48" {
				t.Fatalf("image event: %+v", image)
			}
			if i < 2 && (image.Type != route.prefix+".partial_image" || image.Step != 1) {
				t.Fatalf("preview event: %+v", image)
			}
			if i >= 2 && (image.Type != route.prefix+".completed" || image.Seed == nil || *image.Seed != uint64(23+i%2)) {
				t.Fatalf("completed event: %+v", image)
			}
		}
	}

	var refused *radiance.HTTPError
	if _, err := client.StartVideo(ctx, map[string]json.RawMessage{"model": json.RawMessage(strconv.Quote(radiancefake.FramesVideoModel)),
		"input_reference": json.RawMessage(`"data:image/png;base64,AA=="`)}); !errors.As(err, &refused) || refused.Status != http.StatusBadRequest {
		t.Fatalf("a model that reads file parts took JSON input_reference: %v", err)
	}
	video, err := client.StartVideo(ctx, map[string]json.RawMessage{"model": json.RawMessage(strconv.Quote(radiancefake.VideoModel))})
	if err != nil || video.Status != "queued" {
		t.Fatalf("video: %+v %v", video, err)
	}
	if _, err := client.VideoContent(ctx, video.ID); err == nil {
		t.Fatal("unfinished fake video served content")
	}
	for _, want := range []radiance.Video{{Status: "in_progress", Phase: "sampling"}, {Status: "in_progress", Phase: "encoding"}, {Status: "completed"}} {
		got, err := client.Video(ctx, video.ID)
		if err != nil || got.Status != want.Status || got.Phase != want.Phase {
			t.Fatalf("wanted %s %s, video: %+v %v", want.Status, want.Phase, got, err)
		}
	}
	content, err := client.VideoContent(ctx, video.ID)
	if err != nil {
		t.Fatal(err)
	}
	file, err := io.ReadAll(content)
	content.Close()
	if err != nil || !bytes.Contains(file, []byte("ftyp")) {
		t.Fatalf("video content is not MP4: %v", err)
	}
	if err := client.CancelVideo(ctx, video.ID); err != nil {
		t.Fatal(err)
	}
	_, err = client.Video(ctx, video.ID)
	var missing *radiance.HTTPError
	if !errors.As(err, &missing) || missing.Status != http.StatusNotFound {
		t.Fatalf("cancelled video should be gone: %v", err)
	}
}

func TestFakeRadianceTextProtocol(t *testing.T) {
	server := httptest.NewServer(radiancefake.New())
	defer server.Close()
	client := radiance.New(server.URL, "local-fixture")
	ctx := t.Context()

	const extra = "extra-fixture"
	if _, err := client.SetAdapter(ctx, extra, "/fixture/never-read.safetensors", true); err != nil {
		t.Fatal(err)
	}
	loras, err := client.LoRAs(ctx, radiancefake.ImageModel)
	if err != nil || !bytes.Contains(loras, []byte(radiancefake.Adapter)) || !bytes.Contains(loras, []byte(extra)) {
		t.Fatalf("LoRAs: %s %v", loras, err)
	}
	if _, err := client.SetAdapter(ctx, extra, "", false); err != nil {
		t.Fatal(err)
	}
	loras, err = client.LoRAs(ctx, radiancefake.ImageModel)
	if err != nil || bytes.Contains(loras, []byte(extra)) {
		t.Fatalf("LoRAs after unload: %s %v", loras, err)
	}

	var stream strings.Builder
	reply, err := asking.Ask(ctx, client, radiancefake.ChatModel, []radiance.ChatMessage{{Role: "user", Content: "Hello"}}, nil,
		func(delta string) { stream.WriteString(delta) })
	if err != nil || reply.Content != stream.String() || reply.Content == "" {
		t.Fatalf("chat: %+v %v", reply, err)
	}
	tools := []radiance.ChatTool{{Type: "function", Function: radiance.ToolDefinition{
		Name: "search", Parameters: json.RawMessage(`{"type":"object"}`),
	}}}
	reply, err = asking.Ask(ctx, client, radiancefake.ChatModel, []radiance.ChatMessage{{Role: "user", Content: "fixture:tool"}}, tools, nil)
	if err != nil || len(reply.Calls) != 1 || reply.Calls[0].Function.Name != "search" {
		t.Fatalf("tool call: %+v %v", reply, err)
	}
	caption, err := asking.See(ctx, client, radiancefake.ChatModel, "Describe the image subject, composition, lighting, and visual style in one short sentence.", []string{"data:image/png;base64,aW1hZ2U="})
	if err != nil || !strings.Contains(caption, "synthetic landscape") {
		t.Fatalf("caption: %s %v", caption, err)
	}
	image := "data:image/png;base64,aW1hZ2U="
	reply, err = asking.Ask(ctx, client, radiancefake.ChatModel, []radiance.ChatMessage{{Role: "user", Content: "Look", Images: []string{image, image}}}, nil, nil)
	if err != nil || !strings.HasPrefix(reply.Content, "I see 2 images.") {
		t.Fatalf("reply to images: %+v %v", reply, err)
	}

	// "fixture:hold" streams its text and holds the reply open until the caller gives up.
	held, cancel := context.WithCancel(ctx)
	first := make(chan string, 1)
	go func() {
		_, _ = asking.Ask(held, client, radiancefake.ChatModel, []radiance.ChatMessage{{Role: "user", Content: "fixture:hold Partial"}}, nil,
			func(delta string) { first <- delta })
	}()
	if delta := <-first; delta != "Partial" {
		t.Fatalf("held reply streamed %q", delta)
	}
	cancel()

	vectors, err := client.Embed(ctx, radiancefake.EmbedModel, []string{"a flowering gum", "a flowering gum", "rail tunnel"})
	if err != nil || len(vectors) != 3 || !slices.Equal(vectors[0], vectors[1]) || slices.Equal(vectors[0], vectors[2]) {
		t.Fatalf("embeddings: %+v %v", vectors, err)
	}
}

func TestWithSamplesUsesSampleVideoDimensionsAndDuration(t *testing.T) {
	server := httptest.NewServer(radiancefake.WithSamples(os.DirFS("../../frontend/e2e/samples")))
	defer server.Close()
	client := radiance.New(server.URL, "local-fixture")
	ctx := t.Context()

	video, err := client.StartVideo(ctx, map[string]json.RawMessage{
		"model":  json.RawMessage(strconv.Quote(radiancefake.VideoModel)),
		"prompt": json.RawMessage(`"Lenticular clouds drifting over a range"`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if video.Size != "480x270" || video.Seconds != "3" {
		t.Fatalf("sample video metadata = size %q seconds %q, want 480x270 and 3", video.Size, video.Seconds)
	}
}
