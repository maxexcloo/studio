package library

import (
	"fmt"
	"net/http"
	"path"
	"slices"
	"strconv"
	"strings"

	"go.yaml.in/yaml/v4"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// headroom is how much more than its file a model holds on its cards once loaded, when its header
// does not reveal tensor weights or KV cache geometry.
const (
	headroom          = 1.2
	defaultKVContext  = 16384
	ggufWeightMargin  = 1.05
	safetensorsMargin = 1.15
	runtimeOverhead   = 512 << 20
)

// suggestedEntry is a fleet entry worked out for a model file, the lines of YAML it is in the fleet
// file, and why it is so.
type suggestedEntry struct {
	Entry agent.FleetModel `json:"entry"`
	Text  string           `json:"text"`
	Why   []string         `json:"why"`
}

// cardMemory is what one of the fleet's cards holds in all, on average: Radiance's reported
// total_bytes where present, else what is free on each plus what its resident models hold. Zero
// where Radiance reports no cards.
func cardMemory(live radiance.Fleet) int64 {
	if len(live.Cards) == 0 {
		return 0
	}
	var reported int64
	reportedCards := 0
	for _, c := range live.Cards {
		if c.TotalBytes > 0 {
			reported += c.TotalBytes
			reportedCards++
		}
	}
	if reportedCards == len(live.Cards) {
		return reported / int64(reportedCards)
	}
	var total int64
	for _, c := range live.Cards {
		total += c.FreeBytes
	}
	for _, m := range live.Models {
		if !m.Adapter && m.State == "resident" {
			total += m.Charge * int64(max(m.TP, 1))
		}
	}
	return total / int64(len(live.Cards))
}

// estimateMemory works out how much VRAM a model needs loaded from its header where readable,
// falling back to the flat headroom multiplier on its file size.
func estimateMemory(fileSize int64, info *agent.ModelSizing) (need int64, basis string) {
	if info != nil && info.WeightBytes > 0 {
		if info.KVBytesPerToken > 0 {
			ctx := defaultKVContext
			if info.ContextLength > 0 && info.ContextLength < ctx {
				ctx = info.ContextLength
			}
			kv := info.KVBytesPerToken * int64(ctx)
			need = int64(float64(info.WeightBytes)*ggufWeightMargin) + kv + runtimeOverhead
			label := "GGUF"
			if info.Architecture != "" {
				label = info.Architecture + " GGUF"
			}
			return need, fmt.Sprintf("Its %s holds %s of weights and about %s of KV cache at %s context (%s loaded)",
				label, gigabytes(info.WeightBytes), gigabytes(kv), contextLabel(ctx), gigabytes(need))
		}
		need = max(int64(float64(info.WeightBytes)*safetensorsMargin), info.WeightBytes+runtimeOverhead)
		label := info.Format
		if info.Architecture != "" {
			label = info.Architecture
		}
		return need, fmt.Sprintf("Its %s weights are %s, so it needs about %s loaded",
			label, gigabytes(info.WeightBytes), gigabytes(need))
	}
	need = int64(float64(fileSize) * headroom)
	return need, fmt.Sprintf("Its file is %s, so it needs about %s loaded", gigabytes(fileSize), gigabytes(need))
}

func contextLabel(tokens int) string {
	if tokens >= 1024 && tokens%1024 == 0 {
		return fmt.Sprintf("%dk", tokens/1024)
	}
	return strconv.Itoa(tokens)
}

// commonest is the value most of values share, the first of them on a tie; "" for none.
func commonest(values []string) string {
	counts := map[string]int{}
	best := ""
	for _, v := range values {
		if v == "" {
			continue
		}
		if counts[v]++; counts[v] > counts[best] {
			best = v
		}
	}
	return best
}

// suggestFleetEntry works out a fleet entry for a model file: named by its stem, on as many cards
// as its estimated memory needs, with the LoRA folder and slots most of the fleet's entries share.
func suggestFleetEntry(file agent.File, info *agent.ModelSizing, entries agent.Fleet, live radiance.Fleet) suggestedEntry {
	entry := agent.FleetModel{Name: strings.TrimSuffix(path.Base(file.Name), path.Ext(file.Name)), Model: file.Path, TP: 1}
	var why []string
	if card := cardMemory(live); card > 0 && (file.Size > 0 || (info != nil && info.WeightBytes > 0)) {
		need, basis := estimateMemory(file.Size, info)
		entry.TP = min(max(int((need+card-1)/card), 1), len(live.Cards))
		why = append(why, fmt.Sprintf("%s; each card holds about %s, so it takes %s.",
			basis, gigabytes(card), plural(entry.TP, "card")))
	} else {
		why = append(why, "Radiance didn't report its cards, so it starts on one.")
	}
	var dirs, slots []string
	for _, m := range entries.Models {
		if m.LoRADir != nil {
			dirs = append(dirs, *m.LoRADir)
		}
		if m.MaxLoRAs != nil {
			slots = append(slots, fmt.Sprint(*m.MaxLoRAs))
		}
	}
	if dir := commonest(dirs); dir != "" {
		entry.LoRADir = &dir
		why = append(why, "Its LoRA folder is the one most of Radiance's models share.")
	}
	if count, err := strconv.Atoi(commonest(slots)); err == nil {
		entry.MaxLoRAs = &count
	}
	return suggestedEntry{Entry: entry, Text: entryYAML(entry), Why: why}
}

// entryYAML is a fleet entry as the fleet file's models map holds it.
func entryYAML(m agent.FleetModel) string {
	fields := map[string]any{"model": m.Model, "tp": m.TP}
	if m.LoRADir != nil {
		fields["lora-dir"] = *m.LoRADir
	}
	if m.MaxLoRAs != nil {
		fields["max-loras"] = *m.MaxLoRAs
	}
	out, _ := yaml.Marshal(map[string]map[string]any{m.Name: fields})
	return string(out)
}

func gigabytes(n int64) string { return fmt.Sprintf("%.1f GB", float64(n)/1e9) }

func plural(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	return fmt.Sprintf("%d %ss", n, noun)
}

// suggestFleet answers the fleet entry Studio would give a model file in Radiance's models folder,
// for Add to Radiance… to start from and an administrator to copy.
func (l library) suggestFleet(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !administrator(w, a) || !l.Downloads(w, a) {
		return
	}
	ctx := r.Context()
	listing, err := l.Agent.List(ctx)
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	want := r.URL.Query().Get("path")
	i := slices.IndexFunc(listing.Files, func(f agent.File) bool { return f.Directory == modelKind && f.Path == want })
	if i < 0 {
		plugin.Problem(w, http.StatusNotFound, "Choose a file in the models folder")
		return
	}
	entries, err := l.Agent.Fleet(ctx)
	if err != nil {
		plugin.DownloadFailed(w, err)
		return
	}
	live, err := l.Radiance.FleetLoad(ctx)
	if err != nil {
		live = radiance.Fleet{}
	}
	var info *agent.ModelSizing
	if sizing, err := l.Agent.Sizing(ctx, modelKind, listing.Files[i].Name); err == nil && sizing.WeightBytes > 0 {
		info = &sizing
	}
	plugin.JSON(w, http.StatusOK, suggestFleetEntry(listing.Files[i], info, entries, live))
}
