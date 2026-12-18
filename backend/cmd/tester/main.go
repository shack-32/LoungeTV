// Command tester is the Windows-side worker that runs manual stream checks
// queued from the Lounge TV admin panel. It connects outward to the backend,
// resolves each stream through the same API the TV uses, and probes the direct
// URL locally with ffmpeg.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"loungetv/internal/tester"
)

const version = "1.0.0"

type apiClient struct {
	base  string
	token string
	hc    *http.Client
}

type apiError struct {
	Code    int
	Message string
}

func (e *apiError) Error() string { return e.Message }

func (c *apiClient) post(ctx context.Context, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "LoungeTester/"+version)
	resp, err := c.hc.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(raw))
		var e struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(raw, &e) == nil && e.Error != "" {
			msg = e.Error
		}
		if len(msg) > 400 {
			msg = msg[:400]
		}
		if msg == "" {
			msg = resp.Status
		}
		return &apiError{Code: resp.StatusCode, Message: msg}
	}
	if out != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("backend returned invalid JSON: %w", err)
		}
	}
	return nil
}

type jobItem struct {
	ID           int64  `json:"id"`
	Position     int    `json:"position"`
	Title        string `json:"title"`
	ProviderName string `json:"provider_name"`
	Kind         string `json:"kind"`
}

type job struct {
	ID    int64     `json:"id"`
	Mode  string    `json:"mode"`
	Items []jobItem `json:"items"`
}

type resolveResponse struct {
	URL          string            `json:"url"`
	Headers      map[string]string `json:"headers"`
	Mode         string            `json:"mode"`
	Title        string            `json:"title"`
	ProviderName string            `json:"provider_name"`
}

type resultPost struct {
	Status string        `json:"status"`
	Result tester.Result `json:"result"`
}

func modeTarget(mode string) float64 {
	if mode == "deep" {
		return 12
	}
	return 3
}

func modeLabel(mode string) string {
	if mode == "deep" {
		return "deep 12s"
	}
	return "quick 3s"
}

func postResult(ctx context.Context, api *apiClient, jobID, itemID int64, status string, res tester.Result) error {
	return api.post(ctx, fmt.Sprintf("/api/tester/jobs/%d/items/%d/result", jobID, itemID), resultPost{Status: status, Result: res}, nil)
}

func testItem(ctx context.Context, api *apiClient, tools tester.Tools, jobID int64, mode string, item jobItem) (string, tester.Result) {
	var rr resolveResponse
	if err := api.post(ctx, fmt.Sprintf("/api/tester/jobs/%d/items/%d/resolve", jobID, item.ID), map[string]any{}, &rr); err != nil {
		res := tester.Result{Mode: mode, TargetSeconds: modeTarget(mode), Error: "resolve failed: " + err.Error()}
		return "failed", res
	}
	if rr.Mode != "" {
		mode = rr.Mode
	}
	status, res := tester.Probe(ctx, tools, mode, rr.URL, rr.Headers)
	return status, res
}

func describe(status string, res tester.Result) string {
	parts := []string{fmt.Sprintf("startup %dms", res.StartupMs), fmt.Sprintf("decoded %.1fs/%.1fs", res.DecodedSeconds, res.TargetSeconds)}
	if res.VideoCodec != "" {
		parts = append(parts, fmt.Sprintf("%dx%d %s", res.Width, res.Height, res.VideoCodec))
	}
	if res.HasAudio {
		parts = append(parts, "audio "+res.AudioCodec)
	} else {
		parts = append(parts, "no audio")
	}
	if res.BitrateKbps > 0 {
		parts = append(parts, fmt.Sprintf("%dkbps", res.BitrateKbps))
	}
	if res.Error != "" {
		parts = append(parts, "error: "+res.Error)
	}
	return strings.Join(parts, ", ")
}

func runJob(ctx context.Context, api *apiClient, tools tester.Tools, j *job, concurrency int) {
	fmt.Printf("Job #%d: %s test, %d item(s)\n", j.ID, modeLabel(j.Mode), len(j.Items))
	if concurrency < 1 {
		concurrency = 1
	}
	itemCh := make(chan jobItem)
	var wg sync.WaitGroup
	var mu sync.Mutex
	counts := map[string]int{}
	for w := 0; w < concurrency; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for item := range itemCh {
				label := item.Title
				if item.ProviderName != "" {
					label += " [" + item.ProviderName + "]"
				}
				status, res := testItem(ctx, api, tools, j.ID, j.Mode, item)
				mu.Lock()
				counts[status]++
				mu.Unlock()
				fmt.Printf("  [%s] %s — %s\n", status, label, describe(status, res))
				if err := postResult(ctx, api, j.ID, item.ID, status, res); err != nil {
					fmt.Printf("    ! could not post result for item %d: %v\n", item.ID, err)
				}
			}
		}()
	}
	for _, it := range j.Items {
		select {
		case <-ctx.Done():
			close(itemCh)
			wg.Wait()
			return
		case itemCh <- it:
		}
	}
	close(itemCh)
	wg.Wait()
	if ctx.Err() != nil {
		return
	}
	if err := api.post(ctx, fmt.Sprintf("/api/tester/jobs/%d/complete", j.ID), map[string]any{}, nil); err != nil {
		fmt.Printf("  ! could not complete job #%d: %v\n", j.ID, err)
		return
	}
	fmt.Printf("Job #%d done: ok=%d slow=%d failed=%d\n", j.ID, counts["ok"], counts["slow"], counts["failed"])
}

func fatalIfUnauthorized(err error) bool {
	var ae *apiError
	return errors.As(err, &ae) && (ae.Code == http.StatusUnauthorized || ae.Code == http.StatusForbidden)
}

func main() {
	serverFlag := flag.String("server", env("LOUNGE_SERVER", ""), "Lounge TV backend URL, e.g. http://192.168.1.20:8080")
	tokenFlag := flag.String("token", env("LOUNGE_TESTER_TOKEN", ""), "tester token from Admin → Testers")
	ffmpegFlag := flag.String("ffmpeg", "ffmpeg", "path to ffmpeg")
	ffprobeFlag := flag.String("ffprobe", "ffprobe", "path to ffprobe")
	concurrencyFlag := flag.Int("concurrency", 2, "how many streams to test at once")
	onceFlag := flag.Bool("once", false, "process at most one pending job, then exit")
	flag.Parse()

	base := strings.TrimRight(strings.TrimSpace(*serverFlag), "/")
	token := strings.TrimSpace(*tokenFlag)
	if base == "" || token == "" {
		fmt.Fprintln(os.Stderr, "Usage: lounge-tester --server http://HOST:8080 --token TESTER_TOKEN [--once] [--concurrency 2]")
		os.Exit(2)
	}
	if !strings.Contains(base, "://") {
		base = "http://" + base
	}

	ffmpegPath, err := exec.LookPath(*ffmpegFlag)
	if err != nil {
		fmt.Fprintf(os.Stderr, "ffmpeg not found (%q). Install it or pass --ffmpeg PATH.\n", *ffmpegFlag)
		os.Exit(1)
	}
	ffprobePath, err := exec.LookPath(*ffprobeFlag)
	if err != nil {
		fmt.Fprintf(os.Stderr, "ffprobe not found (%q). Install it or pass --ffprobe PATH.\n", *ffprobeFlag)
		os.Exit(1)
	}
	tools := tester.Tools{FFmpeg: ffmpegPath, FFprobe: ffprobePath}
	ffVersion, err := tester.CheckEnv(tools)
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	api := &apiClient{base: base, token: token, hc: &http.Client{Timeout: 100 * time.Second}}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	info := fmt.Sprintf("Lounge tester %s | %s | concurrency=%d", version, ffVersion, *concurrencyFlag)
	var hb struct {
		PendingJobs int `json:"pending_jobs"`
	}
	if err := api.post(ctx, "/api/tester/heartbeat", map[string]any{"info": info}, &hb); err != nil {
		fmt.Fprintf(os.Stderr, "could not connect to backend: %v\n", err)
		if fatalIfUnauthorized(err) {
			fmt.Fprintln(os.Stderr, "Check that the tester token is current (Admin → Testers).")
		}
		os.Exit(1)
	}
	fmt.Printf("Connected to %s — tester %q\n", base, info)
	if hb.PendingJobs > 0 {
		fmt.Printf("%d test job(s) waiting.\n", hb.PendingJobs)
	}

	// Heartbeat keeps this tester marked online even during a long deep test.
	go func() {
		t := time.NewTicker(15 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				hbctx, cancel := context.WithTimeout(ctx, 10*time.Second)
				_ = api.post(hbctx, "/api/tester/heartbeat", map[string]any{"info": info}, nil)
				cancel()
			}
		}
	}()

	for {
		if ctx.Err() != nil {
			return
		}
		var claim struct {
			Job *job `json:"job"`
		}
		if err := api.post(ctx, "/api/tester/claim", map[string]any{}, &claim); err != nil {
			if ctx.Err() != nil {
				return
			}
			fmt.Printf("claim failed: %v\n", err)
			if fatalIfUnauthorized(err) {
				os.Exit(1)
			}
			if *onceFlag {
				os.Exit(1)
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(3 * time.Second):
			}
			continue
		}
		if claim.Job == nil {
			if *onceFlag {
				fmt.Println("No pending test jobs.")
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(2500 * time.Millisecond):
			}
			continue
		}
		runJob(ctx, api, tools, claim.Job, *concurrencyFlag)
		if *onceFlag {
			return
		}
	}
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
