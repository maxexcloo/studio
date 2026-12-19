package radiance

import (
	"context"
	"encoding/json"
	"net/http"
	"time"
)

type AdapterAction struct {
	Action   string `json:"action"`
	Name     string `json:"lora_name"`
	InFlight int    `json:"in_flight,omitempty"`
}

func (c *Client) SetAdapter(ctx context.Context, name, path string, load bool) (AdapterAction, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	endpoint := "/v1/unload_lora_adapter"
	request := map[string]string{"lora_name": name}
	if load {
		endpoint = "/v1/load_lora_adapter"
		request["lora_path"] = path
	}
	body, err := json.Marshal(request)
	if err != nil {
		return AdapterAction{}, err
	}
	var result AdapterAction
	err = c.json(ctx, http.MethodPost, endpoint, body, &result)
	if err == nil {
		c.InvalidateModels()
	}
	return result, err
}
