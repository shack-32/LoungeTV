// Package tester probes one direct stream URL from the user's PC with
// ffprobe/ffmpeg. It never proxies video; it only watches the same URL the TV
// would play.
package tester

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Result is the structured report posted back to the admin dashboard.
type Result struct {
	Mode           string  `json:"mode"`
	TargetSeconds  float64 `json:"target_seconds"`
	DecodedSeconds float64 `json:"decoded_seconds"`
	StartupMs      int64   `json:"startup_ms"`
	ProbeMs        int64   `json:"probe_ms"`
	WallMs         int64   `json:"wall_ms"`
	Width          int     `json:"width,omitempty"`
	Height         int     `json:"height,omitempty"`
	VideoCodec     string  `json:"video_codec,omitempty"`
	AudioCodec     string  `json:"audio_codec,omitempty"`
	HasAudio       bool    `json:"has_audio"`
	BitrateKbps    int     `json:"bitrate_kbps,omitempty"`
	FPS            string  `json:"fps,omitempty"`
	TimedOut       bool    `json:"timed_out,omitempty"`
	Error          string  `json:"error,omitempty"`
}

// Tools locates the ffmpeg binaries.
type Tools struct {
	FFmpeg  string
	FFprobe string
}

type probeSpec struct {
	target        float64
	minOK         float64
	minSlow       float64
	fullDecode    float64
	maxStartupOK  time.Duration
	probeTimeout  time.Duration
	decodeTimeout time.Duration
}

func specFor(mode string) probeSpec {
	if mode == "deep" {
		return probeSpec{
			target: 12, minOK: 9, minSlow: 4, fullDecode: 10.5,
			maxStartupOK: 10 * time.Second,
			probeTimeout: 18 * time.Second, decodeTimeout: 55 * time.Second,
		}
	}
	return probeSpec{
		target: 3, minOK: 1.5, minSlow: 0.5, fullDecode: 0,
		maxStartupOK: 7 * time.Second,
		probeTimeout: 10 * time.Second, decodeTimeout: 22 * time.Second,
	}
}

type limitedBuffer struct {
	buf bytes.Buffer
	max int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.max <= 0 {
		b.max = 8192
	}
	remain := b.max - b.buf.Len()
	if remain > 0 {
		if len(p) > remain {
			b.buf.Write(p[:remain])
		} else {
			b.buf.Write(p)
		}
	}
	return len(p), nil
}

func (b *limitedBuffer) String() string { return b.buf.String() }

func cleanError(s string) string {
	fields := strings.Fields(s)
	s = strings.Join(fields, " ")
	if len(s) > 450 {
		s = "…" + s[len(s)-450:]
	}
	return s
}

func inputArgs(url string, headers map[string]string) []string {
	args := []string{}
	var keys []string
	for k := range headers {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	ua := ""
	var headerLines []string
	for _, k := range keys {
		v := strings.TrimSpace(headers[k])
		if v == "" {
			continue
		}
		if strings.EqualFold(k, "User-Agent") {
			ua = v
			continue
		}
		headerLines = append(headerLines, k+": "+v+"\r\n")
	}
	if ua != "" {
		args = append(args, "-user_agent", ua)
	}
	if len(headerLines) > 0 {
		args = append(args, "-headers", strings.Join(headerLines, ""))
	}
	args = append(args, "-rw_timeout", "15000000")
	return args
}

type ffprobeOut struct {
	Streams []struct {
		CodecType string `json:"codec_type"`
		CodecName string `json:"codec_name"`
		Width     int    `json:"width"`
		Height    int    `json:"height"`
		AvgFrame  string `json:"avg_frame_rate"`
		BitRate   string `json:"bit_rate"`
	} `json:"streams"`
	Format struct {
		BitRate string `json:"bit_rate"`
	} `json:"format"`
}

func probeStream(ctx context.Context, tools Tools, url string, headers map[string]string, spec probeSpec) (ffprobeOut, time.Duration, error) {
	var out ffprobeOut
	pctx, cancel := context.WithTimeout(ctx, spec.probeTimeout)
	defer cancel()
	args := []string{"-v", "error", "-print_format", "json", "-show_format", "-show_streams"}
	args = append(args, inputArgs(url, headers)...)
	args = append(args, url)
	start := time.Now()
	cmd := exec.CommandContext(pctx, tools.FFprobe, args...)
	var stdout, stderr limitedBuffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	elapsed := time.Since(start)
	if pctx.Err() == context.DeadlineExceeded {
		return out, elapsed, fmt.Errorf("ffprobe timed out after %s", spec.probeTimeout)
	}
	if err != nil {
		msg := cleanError(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return out, elapsed, fmt.Errorf("ffprobe could not read the stream: %s", msg)
	}
	if err := json.Unmarshal(stdout.buf.Bytes(), &out); err != nil {
		return out, elapsed, fmt.Errorf("ffprobe returned unreadable JSON")
	}
	return out, elapsed, nil
}

func parseClock(v string) float64 {
	parts := strings.Split(strings.TrimSpace(v), ":")
	if len(parts) != 3 {
		return 0
	}
	h, e1 := strconv.ParseFloat(parts[0], 64)
	m, e2 := strconv.ParseFloat(parts[1], 64)
	s, e3 := strconv.ParseFloat(parts[2], 64)
	if e1 != nil || e2 != nil || e3 != nil {
		return 0
	}
	return h*3600 + m*60 + s
}

// Probe runs Quick or Deep checking. Quick decodes ~3 seconds; Deep decodes
// ~12 seconds and also flags a slow start. Status is "ok", "slow" or "failed".
//
// ffprobe is only used to enrich the report (codecs, resolution, bitrate). The
// actual ffmpeg decode is authoritative: real IPTV streams are often slow to
// answer ffprobe metadata requests while still playing fine, so a probe error
// must not fail a stream that decodes.
func Probe(ctx context.Context, tools Tools, mode, url string, headers map[string]string) (status string, res Result) {
	spec := specFor(mode)
	res = Result{Mode: mode, TargetSeconds: spec.target}
	started := time.Now()
	defer func() { res.WallMs = time.Since(started).Milliseconds() }()

	info, probeDur, probeErr := probeStream(ctx, tools, url, headers, spec)
	res.ProbeMs = probeDur.Milliseconds()
	if probeErr == nil {
		for _, st := range info.Streams {
			switch st.CodecType {
			case "video":
				if res.VideoCodec == "" {
					res.VideoCodec = st.CodecName
					res.Width, res.Height = st.Width, st.Height
					res.FPS = st.AvgFrame
					if st.BitRate != "" {
						if n, e := strconv.Atoi(st.BitRate); e == nil {
							res.BitrateKbps = n / 1000
						}
					}
				}
			case "audio":
				if !res.HasAudio {
					res.HasAudio = true
					res.AudioCodec = st.CodecName
				}
			}
		}
		if res.BitrateKbps == 0 && info.Format.BitRate != "" {
			if n, e := strconv.Atoi(info.Format.BitRate); e == nil {
				res.BitrateKbps = n / 1000
			}
		}
	}

	dctx, cancel := context.WithTimeout(ctx, spec.decodeTimeout)
	defer cancel()
	args := []string{"-hide_banner", "-nostdin", "-loglevel", "error", "-progress", "pipe:1", "-nostats"}
	args = append(args, inputArgs(url, headers)...)
	args = append(args, "-i", url, "-map", "0:v:0", "-an", "-sn", "-dn", "-t", strconv.FormatFloat(spec.target, 'f', 1, 64), "-f", "null", "-")
	cmd := exec.CommandContext(dctx, tools.FFmpeg, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		res.Error = "could not read ffmpeg output: " + err.Error()
		return "failed", res
	}
	var stderr limitedBuffer
	cmd.Stderr = &stderr
	decStarted := time.Now()
	if err := cmd.Start(); err != nil {
		res.Error = "could not start ffmpeg: " + err.Error()
		return "failed", res
	}
	var maxDecoded float64
	var maxFrames int64
	var startup time.Duration
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		key, val, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		switch strings.TrimSpace(key) {
		case "out_time_us", "out_time_ms":
			if n, e := strconv.ParseInt(strings.TrimSpace(val), 10, 64); e == nil && n > 0 {
				sec := float64(n) / 1e6
				if sec > maxDecoded {
					maxDecoded = sec
				}
				if startup == 0 {
					startup = time.Since(decStarted)
				}
			}
		case "out_time":
			if sec := parseClock(val); sec > maxDecoded {
				maxDecoded = sec
				if startup == 0 {
					startup = time.Since(decStarted)
				}
			}
		case "frame":
			if n, e := strconv.ParseInt(strings.TrimSpace(val), 10, 64); e == nil && n > maxFrames {
				maxFrames = n
				if startup == 0 && n > 0 {
					startup = time.Since(decStarted)
				}
			}
		}
	}
	waitErr := cmd.Wait()
	timedOut := dctx.Err() == context.DeadlineExceeded
	res.DecodedSeconds = maxDecoded
	if maxDecoded == 0 && maxFrames > 0 {
		// Some builds/containers only print frame counts for the first batch.
		res.DecodedSeconds = float64(maxFrames) / 25.0
	}
	res.StartupMs = startup.Milliseconds()
	res.TimedOut = timedOut
	ffErr := ""
	switch {
	case timedOut:
		ffErr = fmt.Sprintf("decode timed out after %s", spec.decodeTimeout)
	case waitErr != nil:
		ffErr = cleanError(stderr.String())
		if ffErr == "" {
			ffErr = waitErr.Error()
		}
	}

	status = "failed"
	switch {
	case res.DecodedSeconds >= spec.minOK && res.StartupMs <= spec.maxStartupOK.Milliseconds() && (spec.fullDecode == 0 || res.DecodedSeconds >= spec.fullDecode):
		status = "ok"
	case res.DecodedSeconds >= spec.minSlow:
		status = "slow"
	}
	if status == "ok" {
		return status, res
	}
	if status == "slow" {
		if res.StartupMs > spec.maxStartupOK.Milliseconds() {
			res.Error = fmt.Sprintf("slow start: first picture after %.1fs", float64(res.StartupMs)/1000)
		} else if timedOut && res.DecodedSeconds < spec.target {
			res.Error = ffErr
		} else if res.DecodedSeconds < spec.target {
			res.Error = fmt.Sprintf("only decoded %.1fs of the %.1fs target before the stream stopped", res.DecodedSeconds, spec.target)
		}
		return status, res
	}
	// Failed: prefer ffmpeg's decode error, falling back to ffprobe's reason.
	switch {
	case ffErr != "":
		res.Error = ffErr
		if probeErr != nil && res.DecodedSeconds == 0 {
			res.Error += " (metadata probe: " + probeErr.Error() + ")"
		}
	case probeErr != nil:
		res.Error = probeErr.Error()
	default:
		res.Error = "stream did not produce a decodable video picture"
	}
	return status, res
}

// CheckEnv verifies ffmpeg/ffprobe are runnable and returns a short version string.
func CheckEnv(tools Tools) (string, error) {
	if tools.FFmpeg == "" || tools.FFprobe == "" {
		return "", errors.New("ffmpeg and ffprobe paths are required")
	}
	out, err := exec.Command(tools.FFmpeg, "-version").Output()
	if err != nil {
		return "", fmt.Errorf("ffmpeg is not runnable: %w", err)
	}
	if _, err := exec.Command(tools.FFprobe, "-version").Output(); err != nil {
		return "", fmt.Errorf("ffprobe is not runnable: %w", err)
	}
	line := strings.SplitN(string(out), "\n", 2)[0]
	return strings.TrimSpace(line), nil
}
