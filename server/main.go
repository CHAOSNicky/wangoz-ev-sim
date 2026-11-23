// Command server runs the Wangoz.EV rules simulator locally and lets the
// Rules editor save value changes back to rules/wangoz-ev-rules.md, then
// commit (and optionally push) them with git.
//
//	go run ./server            # http://localhost:8080
//	go run ./server -push=false -addr :9000
package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const rulesRel = "rules/wangoz-ev-rules.md"

type server struct {
	root   string
	push   bool
	remote string
	mu     sync.Mutex
}

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	root := flag.String("root", ".", "repository root (contains web/ and rules/)")
	push := flag.Bool("push", true, "git push after each commit")
	remote := flag.String("remote", "origin", "git remote to push to")
	flag.Parse()

	abs, err := filepath.Abs(*root)
	if err != nil {
		log.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(abs, rulesRel)); err != nil {
		log.Fatalf("cannot find %s under %s — run from the repo root or pass -root", rulesRel, abs)
	}
	s := &server{root: abs, push: *push, remote: *remote}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/status", s.status)
	mux.HandleFunc("GET /api/rules", s.getRules)
	mux.HandleFunc("POST /api/rules", s.saveRules)
	mux.Handle("GET /rules/", noCache(http.StripPrefix("/rules/", http.FileServer(http.Dir(filepath.Join(abs, "rules"))))))
	mux.Handle("GET /", noCache(http.FileServer(http.Dir(filepath.Join(abs, "web")))))

	log.Printf("Wangoz.EV rules simulator on http://localhost%s (root %s, push=%v)", *addr, abs, *push)
	log.Fatal(http.ListenAndServe(*addr, logRequests(mux)))
}

func (s *server) rulesPath() string { return filepath.Join(s.root, rulesRel) }

func etag(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

func (s *server) status(w http.ResponseWriter, r *http.Request) {
	st := map[string]any{"editable": true, "rulesPath": rulesRel, "push": s.push}
	if out, err := s.git("rev-parse", "--is-inside-work-tree"); err == nil && strings.TrimSpace(out) == "true" {
		branch, _ := s.git("rev-parse", "--abbrev-ref", "HEAD")
		last, _ := s.git("log", "-1", "--format=%h %s (%cr)", "--", rulesRel)
		remotes, _ := s.git("remote")
		st["git"] = map[string]any{
			"branch":     strings.TrimSpace(branch),
			"lastCommit": strings.TrimSpace(last),
			"hasRemote":  strings.Contains(remotes, s.remote),
			"remote":     s.remote,
		}
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *server) getRules(w http.ResponseWriter, r *http.Request) {
	b, err := os.ReadFile(s.rulesPath())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"markdown": string(b), "etag": etag(b)})
}

type saveReq struct {
	Markdown string `json:"markdown"`
	Etag     string `json:"etag"`
	Message  string `json:"message"`
}

func (s *server) saveRules(w http.ResponseWriter, r *http.Request) {
	var req saveReq
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "bad request: " + err.Error()})
		return
	}
	if err := validate(req.Markdown); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	cur, err := os.ReadFile(s.rulesPath())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if req.Etag != "" && req.Etag != etag(cur) {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error": "The rulebook changed on disk since you loaded it. Reload the editor and apply your change again.",
		})
		return
	}
	next := []byte(req.Markdown)
	if bytes.Equal(next, cur) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "etag": etag(cur), "unchanged": true})
		return
	}
	if err := writeAtomic(s.rulesPath(), next); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}

	resp := map[string]any{"ok": true, "etag": etag(next)}
	msg := strings.TrimSpace(req.Message)
	if msg == "" {
		msg = "rules: update values via Rules editor"
	}
	if _, err := s.git("rev-parse", "--is-inside-work-tree"); err != nil {
		resp["warning"] = "Saved, but this folder is not a git repository, so nothing was committed."
		writeJSON(w, http.StatusOK, resp)
		return
	}
	if out, err := s.git("add", rulesRel); err != nil {
		resp["warning"] = "Saved, but git add failed: " + out
		writeJSON(w, http.StatusOK, resp)
		return
	}
	if out, err := s.git("commit", "-m", msg, "--", rulesRel); err != nil {
		resp["warning"] = "Saved, but git commit failed: " + out
		writeJSON(w, http.StatusOK, resp)
		return
	}
	hash, _ := s.git("rev-parse", "--short", "HEAD")
	resp["commit"] = strings.TrimSpace(hash)

	if s.push {
		remotes, _ := s.git("remote")
		if !strings.Contains(remotes, s.remote) {
			resp["warning"] = fmt.Sprintf("Committed locally; no %q remote configured, so nothing was pushed.", s.remote)
		} else if out, err := s.git("push", s.remote, "HEAD"); err != nil {
			resp["warning"] = "Committed locally, but git push failed: " + lastLines(out, 4)
		} else {
			resp["pushed"] = true
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// validate is a light guard against saving something that is clearly not the rulebook.
func validate(md string) error {
	if len(md) < 2000 {
		return errors.New("rulebook looks truncated — refusing to save")
	}
	for _, must := range []string{"## 2. Tariff", "`in_slot_rate_paise_per_km`", "## 19."} {
		if !strings.Contains(md, must) {
			return fmt.Errorf("rulebook is missing %q — refusing to save", must)
		}
	}
	return nil
}

func writeAtomic(path string, b []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".rules-*.md")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func (s *server) git(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = s.root
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func lastLines(s string, n int) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, " | ")
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func noCache(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		h.ServeHTTP(w, r)
	})
}

func logRequests(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			log.Printf("%s %s", r.Method, r.URL.Path)
		}
		h.ServeHTTP(w, r)
	})
}
