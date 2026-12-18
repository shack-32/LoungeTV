// Command devmedia serves the local fixture media over HTTP for smoke tests.
// It is development tooling only; production streams come straight from the
// providers and never pass through this backend.
package main

import (
	"flag"
	"log"
	"mime"
	"net/http"
	"strings"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8090", "listen address")
	dir := flag.String("dir", "../../fixtures/media", "fixture media directory")
	flag.Parse()

	_ = mime.AddExtensionType(".m3u8", "application/vnd.apple.mpegurl")
	_ = mime.AddExtensionType(".ts", "video/mp2t")
	fs := http.FileServer(http.Dir(*dir))
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		if strings.HasSuffix(r.URL.Path, ".m3u8") || strings.HasSuffix(r.URL.Path, ".ts") {
			w.Header().Set("Cache-Control", "no-store")
		}
		fs.ServeHTTP(w, r)
	})
	log.Printf("fixture media on http://%s (dir %s)", *addr, *dir)
	log.Fatal(http.ListenAndServe(*addr, handler))
}
