package radiance

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
)

func (c *Client) Embed(ctx context.Context, model string, input []string) ([][]float64, error) {
	payload, err := json.Marshal(struct {
		Model string   `json:"model"`
		Input []string `json:"input"`
	}{model, input})
	if err != nil {
		return nil, err
	}
	var result struct {
		Data []struct {
			Index     int
			Embedding []float64
		}
	}
	if err := c.json(ctx, http.MethodPost, "/v1/embeddings", payload, &result); err != nil {
		return nil, err
	}
	vectors := make([][]float64, len(input))
	if len(result.Data) != len(input) {
		return nil, errors.New("Radiance returned the wrong number of embeddings")
	}
	for _, item := range result.Data {
		if item.Index < 0 || item.Index >= len(vectors) || len(item.Embedding) == 0 || vectors[item.Index] != nil {
			return nil, errors.New("Radiance returned invalid embeddings")
		}
		vectors[item.Index] = item.Embedding
	}
	return vectors, nil
}

func (c *Client) Caption(ctx context.Context, model, imageURL string) (string, error) {
	return c.Vision(ctx, model, "Describe the image subject, composition, lighting, and visual style in one short sentence.", []string{imageURL})
}

func (c *Client) Vision(ctx context.Context, model, instruction string, images []string) (string, error) {
	content := []map[string]any{{"type": "text", "text": instruction}}
	for _, image := range images {
		content = append(content, map[string]any{"type": "image_url", "image_url": map[string]string{"url": image}})
	}
	payload, err := json.Marshal(map[string]any{
		"model": model, "max_completion_tokens": 128,
		"chat_template_kwargs": map[string]bool{"enable_thinking": false},
		"messages":             []map[string]any{{"role": "user", "content": content}},
	})
	if err != nil {
		return "", err
	}
	var result struct {
		Choices []struct{ Message ChatMessage }
	}
	if err := c.json(ctx, http.MethodPost, "/v1/chat/completions", payload, &result); err != nil {
		return "", err
	}
	if len(result.Choices) == 0 {
		return "", errors.New("Radiance returned no image caption")
	}
	return result.Choices[0].Message.Content, nil
}
