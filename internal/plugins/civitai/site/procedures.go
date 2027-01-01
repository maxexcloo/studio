package site

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/url"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
)

// Procedures calls the API Civitai's site and its own tools use, with one API key: the public one
// reads public collections only, and no comments.
type Procedures struct{ client *remote.Client }

func (s *Service) Procedures(key string) (Procedures, error) {
	return s.ProceduresWithin(key, 30*time.Second)
}

// ProceduresWithin is Procedures for work Civitai may take longer over, such as a post of many files.
func (s *Service) ProceduresWithin(key string, timeout time.Duration) (Procedures, error) {
	// It sits beside the public API: /api/trpc by /api/v1.
	base := *s.Client.Base
	base.Path = strings.TrimSuffix(base.Path, "/v1") + "/trpc"
	client, err := remote.New(base.String(), key, timeout)
	return Procedures{client}, err
}

// Call runs a procedure, a query as GET and a change as POST. A time among a map's values goes with the hint
// Civitai needs to read it as one.
func (c Procedures) Call(ctx context.Context, method, procedure string, input, out any) error {
	sent := map[string]any{"json": input}
	if fields, ok := input.(map[string]any); ok {
		dates := map[string][]string{}
		for name, value := range fields {
			if _, date := value.(time.Time); date {
				dates[name] = []string{"Date"}
			}
		}
		if len(dates) > 0 {
			sent["meta"] = map[string]any{"values": dates}
		}
	}
	body, err := json.Marshal(sent)
	if err != nil {
		return err
	}
	path := "/" + procedure
	if method == "GET" {
		path, body = path+"?input="+url.QueryEscape(string(body)), nil
	}
	var reply struct {
		Result struct{ Data json.RawMessage }
	}
	if err := c.client.JSON(ctx, method, path, body, &reply); err != nil {
		return err
	}
	if out == nil {
		return nil
	}
	data := reply.Result.Data
	// Civitai is moving its replies from an object holding the value to a flattened string.
	var flat string
	if json.Unmarshal(data, &flat) == nil {
		value, err := unflatten(flat)
		if err != nil {
			return err
		}
		if data, err = json.Marshal(value); err != nil {
			return err
		}
	} else {
		var wrapped struct{ JSON json.RawMessage }
		if err := json.Unmarshal(data, &wrapped); err != nil {
			return err
		}
		data = wrapped.JSON
	}
	return json.Unmarshal(data, out)
}

// unflatten reads a devalue string: a list of values in which objects and arrays hold the places
// of their members, and a negative place is a value JSON has no word for.
func unflatten(text string) (any, error) {
	var values []any
	if err := json.Unmarshal([]byte(text), &values); err != nil {
		// A lone number stands for undefined and its kin.
		var constant float64
		if json.Unmarshal([]byte(text), &constant) == nil {
			return nil, nil
		}
		return nil, errors.New("Civitai's reply could not be read")
	}
	var at func(place any, depth int) (any, error)
	at = func(place any, depth int) (any, error) {
		n, ok := place.(float64)
		if !ok || math.IsNaN(n) || math.IsInf(n, 0) || depth > 64 {
			return nil, errors.New("Civitai's reply could not be read")
		}
		if n < 0 {
			return nil, nil
		}
		if n >= float64(len(values)) || n != math.Trunc(n) {
			return nil, errors.New("Civitai's reply could not be read")
		}
		switch value := values[int(n)].(type) {
		case map[string]any:
			out := make(map[string]any, len(value))
			for name, member := range value {
				v, err := at(member, depth+1)
				if err != nil {
					return nil, err
				}
				out[name] = v
			}
			return out, nil
		case []any:
			// A list that opens with a name is a typed value; a date keeps its text.
			if len(value) > 0 {
				if name, typed := value[0].(string); typed {
					if name == "Date" && len(value) == 2 {
						return value[1], nil
					}
					return nil, nil
				}
			}
			out := make([]any, len(value))
			for i, member := range value {
				v, err := at(member, depth+1)
				if err != nil {
					return nil, err
				}
				out[i] = v
			}
			return out, nil
		default:
			return value, nil
		}
	}
	return at(float64(0), 0)
}
