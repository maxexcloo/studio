package radiance

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
)

// Embed embeds each text with a Radiance model, or a cloud one through Gateway.
func (c *Client) Embed(ctx context.Context, model string, input []string) ([][]float64, error) {
	return c.embed(ctx, model, input, len(input))
}

// EmbedImages embeds each image, a data URL, as one content-part input. A cloud model takes the
// gateway's own shape (Bifrost's), which has no image_url part.
func (c *Client) EmbedImages(ctx context.Context, model string, images []string) ([][]float64, error) {
	input := make([][]map[string]any, len(images))
	for i, image := range images {
		if modelnames.IsCloud(model) {
			input[i] = []map[string]any{{"type": "image", "image": map[string]string{"data": image}}}
		} else {
			input[i] = []map[string]any{{"type": "image_url", "image_url": map[string]string{"url": image}}}
		}
	}
	return c.embed(ctx, model, input, len(images))
}

func (c *Client) embed(ctx context.Context, model string, input any, count int) ([][]float64, error) {
	if modelnames.IsCloud(model) && c.upstream == "" {
		if c.Gateway == nil {
			return nil, errNoGateway
		}
		target := modelnames.GatewayID(model)
		if c.Gateway.ResolveModel != nil {
			target = c.Gateway.ResolveModel(model)
		}
		vectors, err := c.Gateway.embed(ctx, target, input, count)
		return vectors, withhold(err)
	}
	payload, err := json.Marshal(struct {
		Model string `json:"model"`
		Input any    `json:"input"`
	}{model, input})
	if err != nil {
		return nil, err
	}
	var result struct {
		Usage struct {
			PromptTokens int `json:"prompt_tokens"`
		}
		Data []struct {
			Index     int
			Embedding []float64
		}
	}
	target := c
	if c.text != nil {
		target = c.text
	}
	t := timing{start: time.Now()}
	err = target.json(ctx, http.MethodPost, "/v1/embeddings", payload, &result)
	t.prompt = result.Usage.PromptTokens
	c.sample(ctx, model, "embed", t, err)
	if err != nil {
		return nil, err
	}
	vectors := make([][]float64, count)
	if len(result.Data) != count {
		return nil, errors.New(c.label() + " returned the wrong number of embeddings")
	}
	for _, item := range result.Data {
		if item.Index < 0 || item.Index >= len(vectors) || len(item.Embedding) == 0 || vectors[item.Index] != nil {
			return nil, errors.New(c.label() + " returned invalid embeddings")
		}
		vectors[item.Index] = item.Embedding
	}
	return vectors, nil
}

func (c *Client) Caption(ctx context.Context, model, imageURL string) (string, error) {
	return c.VisionReply(ctx, model, "Describe the image subject, composition, lighting, and visual style in one short sentence.", []string{imageURL})
}

// VisionReply reads images with a vision chat model, replying within its job's cap. Images come
// before the instruction so Radiance's content-hashed multimodal prefix cache can hit when the
// same image is inspected with different prompts.
func (c *Client) VisionReply(ctx context.Context, model, instruction string, images []string) (string, error) {
	ctx, done := c.asking(ctx, model)
	defer done()
	ctx = WithReasoningEffort(ctx, cmp.Or(presetEffort(ctx, c.known(model)), "none"))
	ask := func(ctx context.Context) (string, error) {
		return stepped(ctx, c, model, func(ctx context.Context) (string, error) { return c.visionReply(ctx, model, instruction, images) })
	}
	return Whole(ctx, model, func(ctx context.Context) (string, error) {
		reply, err := ask(ctx)
		if resends(ctx, model, err) {
			return ask(ctx)
		}
		return reply, err
	})
}

func (c *Client) visionReply(ctx context.Context, model, instruction string, images []string) (string, error) {
	asked, done := model, func() {}
	if c.text == nil {
		var err error
		if asked, done, err = c.turn(ctx, model); err != nil {
			return "", err
		}
	}
	defer done()
	ctx, prepared := Prepared(ctx, c.known(model), []ChatMessage{{Role: "user", Content: instruction}})
	instruction = prepared[0].Content
	content := make([]map[string]any, 0, len(images)+1)
	for _, image := range images {
		content = append(content, map[string]any{"type": "image_url", "image_url": map[string]string{"url": image}})
	}
	content = append(content, map[string]any{"type": "text", "text": instruction})
	req := map[string]any{
		// reasoning_effort "none" turns thinking off on Radiance and the cloud gateway alike.
		"model": asked, "max_completion_tokens": Room(ctx, cmp.Or(MaxTokens(ctx), 400)), "stream": true, "stream_options": map[string]bool{"include_usage": true},
		"reasoning_effort": ReasoningEffort(ctx), "priority": priority(ctx),
		"messages": []map[string]any{{"role": "user", "content": content}},
	}
	set, _ := ctx.Value(samplingKey{}).(sampling)
	if set.temperature != nil {
		req["temperature"] = *set.temperature
	}
	if set.topP != nil {
		req["top_p"] = *set.topP
	}
	format := ReplyFormat(ctx)
	if format == nil && wantJSONObject(ctx) {
		if modelnames.IsCloud(model) {
			format = map[string]string{"type": "json_object"}
		} else if card, err := c.card(ctx, model); err == nil && card.Capabilities.Grammar {
			format = map[string]string{"type": "json_object"}
		}
	}
	if format != nil {
		req["response_format"] = format
	}
	payload, err := json.Marshal(req)
	if err != nil {
		return "", err
	}
	reply, err := c.stream(ctx, model, payload, nil)
	return reply.Content, cutShort(reply, err)
}
