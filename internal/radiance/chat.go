package radiance

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
)

type ChatFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type ChatCall struct {
	ID       string       `json:"id"`
	Type     string       `json:"type"`
	Function ChatFunction `json:"function"`
}

type ChatMessage struct {
	Role       string     `json:"role"`
	Content    string     `json:"content,omitempty"`
	Calls      []ChatCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
}

type ChatTool struct {
	Type     string         `json:"type"`
	Function ToolDefinition `json:"function"`
}

type ToolDefinition struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Parameters  json.RawMessage `json:"parameters"`
}

func (c *Client) Chat(ctx context.Context, model string, messages []ChatMessage, tools []ChatTool, delta func(string)) (ChatMessage, error) {
	var reply ChatMessage
	payload, err := json.Marshal(struct {
		Model    string        `json:"model"`
		Messages []ChatMessage `json:"messages"`
		Tools    []ChatTool    `json:"tools,omitempty"`
		Stream   bool          `json:"stream"`
		Max      int           `json:"max_completion_tokens"`
	}{model, messages, tools, true, 4096})
	if err != nil {
		return reply, err
	}
	body, err := c.request(ctx, http.MethodPost, "/v1/chat/completions", payload)
	if err != nil {
		return reply, err
	}
	defer body.Close()
	reply.Role = "assistant"
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 4096), 2<<20)
	var content strings.Builder
	finish := ""
	total := 0
	for scanner.Scan() {
		line, ok := strings.CutPrefix(scanner.Text(), "data:")
		if !ok {
			continue
		}
		line = strings.TrimSpace(line)
		if line == "[DONE]" {
			break
		}
		total += len(line)
		if total > 4<<20 {
			return reply, errors.New("Radiance chat stream exceeded the response limit")
		}
		var chunk struct {
			errorBody
			Choices []struct {
				Delta struct {
					Content string
					Calls   []struct {
						ChatCall
						Index int
					} `json:"tool_calls"`
				}
				Finish string `json:"finish_reason"`
			}
		}
		if err := json.Unmarshal([]byte(line), &chunk); err != nil {
			return reply, err
		}
		if chunk.Error.Message != "" {
			return reply, errors.New(chunk.Error.Message)
		}
		if len(chunk.Choices) == 0 {
			continue
		}
		choice := chunk.Choices[0]
		if choice.Delta.Content != "" {
			content.WriteString(choice.Delta.Content)
			if delta != nil {
				delta(choice.Delta.Content)
			}
		}
		for _, c := range choice.Delta.Calls {
			if c.Index < 0 || c.Index >= 8 {
				return reply, errors.New("Radiance returned an invalid tool index")
			}
			for len(reply.Calls) <= c.Index {
				reply.Calls = append(reply.Calls, ChatCall{Type: "function"})
			}
			call := &reply.Calls[c.Index]
			if c.ID != "" {
				call.ID = c.ID
			}
			call.Function.Name += c.Function.Name
			call.Function.Arguments += c.Function.Arguments
		}
		if choice.Finish != "" {
			finish = choice.Finish
		}
	}
	if err := scanner.Err(); err != nil {
		return reply, err
	}
	reply.Content = content.String()
	switch finish {
	case "stop", "length":
		if len(reply.Calls) > 0 {
			return reply, errors.New("Radiance ended with unfinished tool calls")
		}
	case "tool_calls":
		if len(reply.Calls) == 0 {
			return reply, errors.New("Radiance ended without tool calls")
		}
		for _, call := range reply.Calls {
			if call.ID == "" || call.Function.Name == "" || !json.Valid([]byte(call.Function.Arguments)) {
				return reply, errors.New("Radiance returned an incomplete tool call")
			}
		}
	default:
		return reply, fmt.Errorf("Radiance chat ended without a completion: %q", finish)
	}
	return reply, nil
}
