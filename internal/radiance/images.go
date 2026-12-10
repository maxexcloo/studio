package radiance

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

type Image struct {
	Type   string  `json:"type"`
	Base64 string  `json:"b64_json"`
	Format string  `json:"output_format"`
	Size   string  `json:"size"`
	Index  int     `json:"index"`
	Step   int     `json:"partial_image_index"`
	Seed   *uint64 `json:"seed"`
	// Served is the pool member that ran the image, when the request named a pool.
	Served string `json:"model"`
}

// Images streams an image request's events to receive. Radiance answers once the request is in
// its model's queue, which can wait for a LoRA slot, so the call waits as long as ctx allows.
func (c *Client) Images(ctx context.Context, path string, request []byte, receive func(Image) error) error {
	body, err := c.request(context.WithValue(ctx, patientKey{}, true), http.MethodPost, "/v1/images/"+path, request)
	if err != nil {
		return err
	}
	defer body.Close()
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 16<<10), 64<<20)
	var data strings.Builder
	for scanner.Scan() {
		line := scanner.Text()
		if value, ok := strings.CutPrefix(line, "data:"); ok {
			if data.Len() > 0 {
				data.WriteByte('\n')
			}
			data.WriteString(strings.TrimPrefix(value, " "))
			if data.Len() > 64<<20 {
				return errors.New("Radiance image event exceeds 64 MiB")
			}
			continue
		}
		if line != "" || data.Len() == 0 {
			continue
		}
		raw := data.String()
		data.Reset()
		if raw == "[DONE]" {
			return nil
		}
		var image Image
		if err := json.Unmarshal([]byte(raw), &image); err != nil {
			return err
		}
		if image.Type == "error" {
			var body errorBody
			if err := json.Unmarshal([]byte(raw), &body); err != nil {
				return err
			}
			return errors.New("Radiance: " + body.Error.Message)
		}
		if strings.HasSuffix(image.Type, ".partial_image") || strings.HasSuffix(image.Type, ".completed") {
			if image.Base64 == "" {
				return errors.New("Radiance image event has no image")
			}
			if err := receive(image); err != nil {
				return err
			}
		}
	}
	return scanner.Err()
}
