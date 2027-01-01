package radiancefake

import (
	"encoding/json"
	"hash/fnv"
	"io"
	"maps"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"unicode"

	"github.com/maxexcloo/studio/internal/llm/ideas/ideastest"
)

// ideas counts the ideas the fake wrote for Dream.
var ideas atomic.Int64

// writerKey finds the key a writer asks its text or prompt under.
var writerKey = regexp.MustCompile(`Reply with JSON only: \{"(text|prompt|title)"`)

type adapterCatalogue struct {
	mu sync.Mutex
	// names maps each adapter to its base_model.
	names map[string]string
}

func (a *adapterCatalogue) list(w http.ResponseWriter, r *http.Request) {
	model := r.URL.Query().Get("model")
	// Radiance lists a cold model's adapter files without loading it.
	if model != "" && model != ImageModel && model != ColdModel {
		problem(w, http.StatusNotFound, "unknown image model")
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	data := []map[string]any{}
	// Radiance lists the whole shared folder whatever the model.
	for _, name := range slices.Sorted(maps.Keys(a.names)) {
		data = append(data, map[string]any{"id": name, "object": "lora", "rank": adapterRank, "metadata": map[string]any{"base_model": a.names[name]}})
	}
	respond(w, http.StatusOK, map[string]any{"object": "list", "data": data})
}

// validate answers as Radiance does on the open image model: compatible for adapters it has whose
// ranks fit its max_lora_rank together, 400 for more, 404 for any other adapter, and 409 on the
// cold model, which validating doesn't load.
func (a *adapterCatalogue) validate(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Model string `json:"model"`
		LoRAs []struct {
			Name string `json:"name"`
		} `json:"loras"`
	}
	if !decode(w, r, &input) {
		return
	}
	switch {
	case input.Model == ColdModel:
		problem(w, http.StatusConflict, "model is cold; this read does not bring it back")
		return
	case input.Model != ImageModel || len(input.LoRAs) == 0:
		problem(w, http.StatusNotFound, "unknown image model")
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, l := range input.LoRAs {
		if a.names[l.Name] != imageBase {
			problem(w, http.StatusNotFound, "none of the adapters' modules is a module of this model")
			return
		}
	}
	if adapterRank*len(input.LoRAs) > imageLoRARank {
		problem(w, http.StatusBadRequest, "adapter combination is not exact: a module was approximated")
		return
	}
	respond(w, http.StatusOK, map[string]string{"model": input.Model, "compatibility": "compatible"})
}

func (a *adapterCatalogue) change(w http.ResponseWriter, r *http.Request, load bool) {
	var input struct {
		Name string `json:"lora_name"`
		Path string `json:"lora_path"`
	}
	if !decode(w, r, &input) {
		return
	}
	if input.Name == "" || load && input.Path == "" {
		problem(w, http.StatusBadRequest, "expected an adapter name and load path")
		return
	}
	a.mu.Lock()
	_, known := a.names[input.Name]
	action := "unloaded"
	if load {
		a.names[input.Name] = imageBase
		action = "loaded"
	} else {
		delete(a.names, input.Name)
	}
	a.mu.Unlock()
	if !load && !known {
		problem(w, http.StatusNotFound, "unknown fixture adapter")
		return
	}
	respond(w, http.StatusOK, map[string]string{"action": action, "lora_name": input.Name})
}

// compiled answers the prompt compiler (package ideas): it names ideas, four colors where a prompt is varied,
// writes each into its prompt, saying in its label how many pictures it was given, and finds nothing overused.
func compiled(system, content string, pictures int) (string, bool) {
	_, base, varied := strings.Cut(content, "The prompt to vary: ")
	base, _, _ = strings.Cut(base, "\n")
	if reply, ok := ideastest.Reply(system); ok {
		if varied {
			reply = ideastest.Ideas("in red", "in blue", "in green", "in gold")
		}
		// A test names the ideas by asking for them after this prefix.
		if _, named, ok := strings.Cut(content, "The request: fixture:reply "); ok && strings.Contains(named, `"ideas"`) {
			reply = named
		}
		return reply, true
	}
	if _, idea, ok := strings.Cut(content, "The idea: "); ok && strings.HasPrefix(system, "Write the finished generation prompt") {
		prompt := strings.TrimSpace(base + " " + idea)
		if rest, ok := strings.CutPrefix(idea, "fixture:slow "); ok {
			prompt = "fixture:slow " + base + " " + rest
		}
		label := "Fixture Idea"
		if pictures > 0 {
			label += " From " + strconv.Itoa(pictures)
		}
		reply, _ := json.Marshal(map[string]string{"label": label, "brief": idea, "prompt": prompt})
		return string(reply), true
	}
	return `{"overused":[]}`, strings.Contains(system, `{"overused": `)
}

func chat(w http.ResponseWriter, r *http.Request, chatLoad *loader) {
	var input struct {
		Model         string `json:"model"`
		Stream        bool   `json:"stream"`
		StreamOptions struct {
			IncludeUsage bool `json:"include_usage"`
		} `json:"stream_options"`
		Messages []struct {
			Role    string          `json:"role"`
			Content json.RawMessage `json:"content"`
		} `json:"messages"`
		Tools []struct {
			Function struct {
				Name string `json:"name"`
			} `json:"function"`
		} `json:"tools"`
	}
	if !decode(w, r, &input) {
		return
	}
	if input.Model != ChatModel {
		problem(w, http.StatusNotFound, "unknown chat model")
		return
	}
	if len(input.Messages) == 0 {
		problem(w, http.StatusBadRequest, "expected at least one message")
		return
	}
	if chatLoad != nil && chatLoad.current() != "resident" {
		keepalive := func() error { return nil }
		if input.Stream {
			w.Header().Set("Content-Type", "text/event-stream")
			keepalive = func() error {
				if _, err := io.WriteString(w, ": loading model "+input.Model+"\n\n"); err != nil {
					return err
				}
				return http.NewResponseController(w).Flush()
			}
			if http.NewResponseController(w).Flush() != nil {
				return
			}
		}
		if chatLoad.wait(r, keepalive) != nil {
			return
		}
	}
	last := input.Messages[len(input.Messages)-1]
	var content string
	isText := json.Unmarshal(last.Content, &content) == nil
	// What Chat adds after the person's words isn't part of a fixture command.
	const added = "\n\nFrom Studio, not the person:"
	content, _, _ = strings.Cut(content, added)
	parts := []string{"A deterministic ", "Studio fixture reply."}
	var system string
	_ = json.Unmarshal(input.Messages[0].Content, &system)
	// Recreate With AI's writer replies with a prompt for the picture it was told of.
	if strings.Contains(string(input.Messages[0].Content), "prompt that recreates a picture") {
		parts = []string{`{"prompt":"A small synthetic landscape with a bright foreground, soft daylight","negative":"blurry"}`}
	}
	// Dream's idea writer gets a new idea each time, as it turns a repeat away.
	if strings.Contains(string(input.Messages[0].Content), "You write one new ") {
		n := ideas.Add(1)
		scenes := []string{
			"sunlit terraced vineyard above misty river valley",
			"weathered timber lighthouse overlooking stormy basalt cliffs",
			"quiet botanical greenhouse filled with hanging ferns",
			"narrow cobblestone alleyway glowing under paper lanterns",
			"desert canyon archway bathed in copper dusk",
			"snowy pine cabin beside frozen alpine mirror",
			"bustling harbour fishmarket beneath overcast morning clouds",
			"ancient sandstone courtyard bordered by olive trees",
			"industrial glass foundry lit by molten amber",
			"coastal tidal pools reflecting crimson horizon clouds",
			"mountain observatory dome rising above cedar ridge",
			"floating bamboo pavilion anchored among blooming lotus",
		}
		parts = []string{`{"prompt":"Fixture idea ` + strconv.FormatInt(n, 10) + `, ` + scenes[int(n-1)%len(scenes)] + `"}`}
	}
	if reply, ok := compiled(system, content, 0); ok {
		parts = []string{reply}
	}
	// Pick for Me gets the first of the approaches it lists.
	if _, listed, ok := strings.Cut(system, "\n- "); ok && strings.Contains(system, `"choice": "<`) {
		name, _, _ := strings.Cut(listed, ": ")
		reply, _ := json.Marshal(map[string]string{"choice": name})
		parts = []string{string(reply)}
	}
	// A test chooses the reply by sending it after this prefix.
	if reply, ok := strings.CutPrefix(content, "fixture:reply "); ok {
		parts = []string{reply}
	}
	// "fixture:history" replies with the user messages sent, joined by "|", so a test can read the context.
	if content == "fixture:history" {
		var said []string
		for _, m := range input.Messages {
			var text string
			if m.Role == "user" && json.Unmarshal(m.Content, &text) == nil {
				text, _, _ = strings.Cut(text, added)
				said = append(said, text)
			}
		}
		parts = []string{strings.Join(said, "|")}
	}
	// "fixture:system" replies with the system message, so a test can read the instruction sent.
	if content == "fixture:system" {
		parts = []string{system}
	}
	// A writer asking for its text or prompt in a JSON object gets the reply there.
	if key := writerKey.FindStringSubmatch(system); key != nil && !strings.HasPrefix(strings.Join(parts, ""), "{") {
		reply, _ := json.Marshal(map[string]string{key[1]: strings.Join(parts, "")})
		parts = []string{string(reply)}
	}
	// "fixture:hold <text>" streams the text, then holds the reply open until the request ends.
	held, hold := strings.CutPrefix(content, "fixture:hold ")
	if hold {
		parts = []string{held}
	}
	// "fixture:cut <text>" streams the text, then closes the stream before it finishes. When Chat
	// automatically continues a cut-off reply, cut the continuation too so tests still see the failure.
	cut, ended := strings.CutPrefix(content, "fixture:cut ")
	if ended {
		parts = []string{cut}
	} else if strings.HasPrefix(content, "Your last reply was cut off.") && len(input.Messages) >= 3 {
		var prev string
		if input.Messages[len(input.Messages)-3].Role == "user" &&
			json.Unmarshal(input.Messages[len(input.Messages)-3].Content, &prev) == nil &&
			strings.HasPrefix(prev, "fixture:cut ") {
			parts, ended = nil, true
		}
	}
	// "fixture:leave <text>" streams the text, then ends the reply as Radiance does when its model makes
	// way for another.
	left, leaves := strings.CutPrefix(content, "fixture:leave ")
	if leaves {
		parts = []string{left}
	}
	// "fixture:think <text>" streams the text as reasoning, as Radiance spells it both ways, then
	// holds the reply open before any answer.
	thought, think := strings.CutPrefix(content, "fixture:think ")
	if think {
		parts, hold = nil, true
	}
	if !isText {
		// A reply to images says how many the last message carried, unless a test sets fixture:reply.
		var items []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		}
		_ = json.Unmarshal(last.Content, &items)
		count := 0
		var textPart string
		for _, part := range items {
			if part.Type == "image_url" {
				count++
			} else if part.Type == "text" && textPart == "" {
				textPart = part.Text
			}
		}
		textPart, _, _ = strings.Cut(textPart, added)
		if reply, ok := strings.CutPrefix(textPart, "fixture:reply "); ok {
			parts = []string{reply}
		} else {
			seen := "I see " + strconv.Itoa(count) + " images. "
			if count == 1 {
				seen = "I see 1 image. "
			}
			parts = []string{seen, "A small synthetic landscape with a bright foreground."}
			if reply, ok := compiled(system, textPart, count); ok {
				parts = []string{reply}
			}
			if strings.Contains(textPart, `{"issue": `) {
				parts = []string{`{"issue":"The upper branches are cropped."}`}
			}
			if strings.Contains(textPart, `{"box": `) {
				// A fault is in the picture's upper left, but one that names nothing isn't there.
				parts = []string{`{"box":{"left":100,"top":150,"right":400,"bottom":450},"repair":"Redraw the cut upper branch as a whole branch with small green leaves, in the same soft daylight."}`}
				if strings.Contains(textPart, `What is wrong: "nothing`) {
					parts = []string{`{"box":null,"repair":""}`}
				}
			}
			if strings.Contains(textPart, `"prompt_match":`) {
				parts = []string{`{"composition":8,"consistency":6,"detail":7,"prompt_match":9,"realism":5}`}
			}
			if strings.Contains(string(last.Content), "base64,cmVqZWN0") {
				problem(w, http.StatusBadRequest, "unreadable image")
				return
			}
			if strings.Contains(string(last.Content), "searchable media library") {
				parts = []string{"```json\n" + `{"title":"Synthetic Landscape","caption":"A small synthetic landscape with a bright foreground.","tags":["Landscape","synthetic","bright foreground"]}` + "\n```"}
			}
			if key := writerKey.FindStringSubmatch(system); key != nil && !strings.HasPrefix(strings.Join(parts, ""), "{") {
				reply, _ := json.Marshal(map[string]string{key[1]: strings.Join(parts, "")})
				parts = []string{string(reply)}
			}
		}
	}
	if strings.HasPrefix(system, "You find the look a set of pictures share") {
		parts = []string{`{"name":"Quiet Coast","brief":"Empty beaches at first light.","look":"soft haze, muted film tones","prompt":"A lone jetty at dawn, soft haze, muted film tones"}`}
	}
	if strings.HasPrefix(system, "Write a character: ") {
		parts = []string{`{"name":"Mara","appearance":"a tall woman in her thirties with short silver hair and green eyes, wearing a navy wool peacoat"}`}
	}
	if m := shotCount.FindStringSubmatch(system); m != nil {
		parts = []string{writtenShots(m[1], system)}
	}
	// "fixture:tool" calls search; "fixture:tool <name> <arguments>" calls the named tool, offered or named, and
	// "fixture:tools <count> <name> <arguments>" calls it count times at once,
	// each with its number, from 1, for "fixture:nth" in the arguments.
	name, arguments, count := "search", `{"query":"fixture"}`, 1
	if rest, ok := strings.CutPrefix(content, "fixture:tool "); ok {
		name, arguments, _ = strings.Cut(rest, " ")
	}
	if rest, ok := strings.CutPrefix(content, "fixture:tools "); ok {
		var n string
		n, rest, _ = strings.Cut(rest, " ")
		name, arguments, _ = strings.Cut(rest, " ")
		count, _ = strconv.Atoi(n)
	}
	tool := false
	if last.Role == "user" && strings.HasPrefix(content, "fixture:tool") {
		for _, definition := range input.Tools {
			tool = tool || definition.Function.Name == name
		}
		// Chat takes a call to one it only names, without its being found first.
		_, named, _ := strings.Cut(system, "available via find_tools: ")
		named, _, _ = strings.Cut(named, ".")
		tool = tool || slices.Contains(strings.Split(named, ", "), name)
	}
	calls, given := make([]any, count), make([]string, count)
	for i := range calls {
		given[i] = strings.ReplaceAll(arguments, "fixture:nth", strconv.Itoa(i+1))
		calls[i] = map[string]any{
			"id": "call_fixture_" + strconv.Itoa(i), "type": "function",
			"function": map[string]string{"name": name, "arguments": given[i]},
		}
	}
	finish := "stop"
	if tool {
		finish = "tool_calls"
	}
	if !input.Stream {
		msg := map[string]any{"role": "assistant", "content": strings.Join(parts, "")}
		if tool {
			msg["content"], msg["tool_calls"] = nil, calls
		}
		respond(w, http.StatusOK, map[string]any{
			"id": "chatcmpl_fixture", "object": "chat.completion", "model": ChatModel,
			"choices": []any{map[string]any{"index": 0, "message": msg, "finish_reason": finish}},
		})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	chunk := func(delta map[string]any, reason any) error {
		return event(w, "", map[string]any{
			"id": "chatcmpl_fixture", "object": "chat.completion.chunk", "model": ChatModel,
			"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": reason}},
		})
	}
	if tool {
		// Each call streams its name, then its arguments in two pieces, interleaved with the others.
		for step := range 3 {
			for i := range calls {
				half := len(given[i]) / 2
				piece := []string{"", given[i][:half], given[i][half:]}[step]
				delta := map[string]any{"index": i, "function": map[string]string{"arguments": piece}}
				if step == 0 {
					delta = map[string]any{"index": i, "id": "call_fixture_" + strconv.Itoa(i), "type": "function",
						"function": map[string]string{"name": name, "arguments": ""}}
				}
				if err := chunk(map[string]any{"tool_calls": []any{delta}}, nil); err != nil {
					return
				}
			}
		}
	} else {
		if think {
			if err := chunk(map[string]any{"reasoning_content": thought, "reasoning": thought}, nil); err != nil {
				return
			}
		}
		for _, part := range parts {
			if err := chunk(map[string]any{"content": part}, nil); err != nil {
				return
			}
		}
		if hold {
			<-r.Context().Done()
			return
		}
		if ended {
			return
		}
		if leaves {
			if chunk(map[string]any{}, "error") == nil && event(w, "", map[string]any{"error": map[string]any{
				"message": "this model is stopping or leaving its cards; send the request again",
				"type":    "rate_limit_error", "param": nil, "code": "server_overloaded"}}) == nil {
				done(w)
			}
			return
		}
	}
	if chunk(map[string]any{}, finish) != nil {
		return
	}
	// The usage chunk counts a word of the reply as a token.
	if input.StreamOptions.IncludeUsage && event(w, "", map[string]any{
		"id": "chatcmpl_fixture", "object": "chat.completion.chunk", "model": ChatModel, "choices": []any{},
		"usage": map[string]int{"completion_tokens": max(1, len(strings.Fields(strings.Join(parts, " "))))},
	}) != nil {
		return
	}
	done(w)
}

func embeddings(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Model string          `json:"model"`
		Input json.RawMessage `json:"input"`
	}
	if !decode(w, r, &input) {
		return
	}
	if input.Model != EmbedModel {
		problem(w, http.StatusNotFound, "unknown embedding model")
		return
	}
	var texts []string
	pictures := false
	if json.Unmarshal(input.Input, &texts) != nil {
		texts = nil
		var text string
		var images [][]struct {
			ImageURL struct{ URL string } `json:"image_url"`
		}
		if json.Unmarshal(input.Input, &text) == nil {
			texts = []string{text}
		} else if json.Unmarshal(input.Input, &images) == nil {
			// An image's vector reads its data URL as words, so equal images embed equally. None shows
			// what a text says.
			pictures = true
			for _, parts := range images {
				// An image whose bytes start "reject" is one Radiance can't read.
				if len(parts) != 1 || parts[0].ImageURL.URL == "" || strings.Contains(parts[0].ImageURL.URL, "base64,cmVqZWN0") {
					problem(w, http.StatusBadRequest, "expected one image per input")
					return
				}
				texts = append(texts, parts[0].ImageURL.URL)
			}
		}
	}
	if len(texts) == 0 || len(texts) > 256 {
		problem(w, http.StatusBadRequest, "expected 1–256 texts")
		return
	}
	data := make([]map[string]any, len(texts))
	for i, text := range texts {
		data[i] = map[string]any{"index": i, "object": "embedding", "embedding": vector(text, pictures)}
	}
	respond(w, http.StatusOK, map[string]any{"object": "list", "model": EmbedModel, "data": data})
}

// vector counts a text's words by hash, a picture's apart from a text's.
func vector(text string, picture bool) []float64 {
	words := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r)
	})
	if len(words) == 0 {
		words = []string{text}
	}
	values := make([]float64, 64)
	half := values[:32]
	if picture {
		half = values[32:]
	}
	for _, word := range words {
		hasher := fnv.New32a()
		_, _ = hasher.Write([]byte(word))
		half[hasher.Sum32()%uint32(len(half))]++
	}
	var norm float64
	for _, value := range values {
		norm += value * value
	}
	norm = math.Sqrt(norm)
	for i := range values {
		values[i] /= norm
	}
	return values
}

// inputTokens counts a chat request's prompt as a token per four bytes of its messages and tools.
func inputTokens(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Model    string          `json:"model"`
		Messages json.RawMessage `json:"messages"`
		Tools    json.RawMessage `json:"tools"`
	}
	if !decode(w, r, &input) {
		return
	}
	if input.Model != ChatModel {
		problem(w, http.StatusNotFound, "unknown chat model")
		return
	}
	respond(w, http.StatusOK, map[string]any{"object": "response.input_tokens", "input_tokens": (len(input.Messages) + len(input.Tools)) / 4})
}

var (
	shotCount  = regexp.MustCompile(`^Write the shot list of one short video .*: exactly (\d+) shot`)
	shotPeople = regexp.MustCompile(`(?m)^- (\w[\w ]*): `)
)

// writtenShots is a shot list of as many shots as asked for, its first showing everyone listed.
func writtenShots(count, system string) string {
	people := []string{}
	for _, m := range shotPeople.FindAllStringSubmatch(system, -1) {
		people = append(people, m[1])
	}
	n, _ := strconv.Atoi(count)
	shots := make([]map[string]any, n)
	for i := range shots {
		shots[i] = map[string]any{"prompt": "A ferry crosses a quiet harbor at dawn, view " + strconv.Itoa(i+1), "camera": "slow push in",
			"seconds": 4, "characters": people}
		people = []string{}
	}
	reply, _ := json.Marshal(map[string]any{"title": "Harbor at Dawn", "shots": shots})
	return string(reply)
}
