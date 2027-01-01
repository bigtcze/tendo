package httpx

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/httpx/apimodel"
	"github.com/go-chi/chi/v5"
)

var safeID = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

// routeLabelKey carries a *string that handlers set to a fixed log route label.
type routeLabelKey struct{}

// faultKey carries a *string that handlers set to a fixed operational fault class.
type faultKey struct{}

// RecordFault attaches a fixed, non-sensitive fault class to the request's
// access log entry, which is then written at error level. The class must be a
// constant: never a credential, hash, identifier or raw error text.
func RecordFault(r *http.Request, class string) {
	RecordFaultContext(r.Context(), class)
}

// RecordFaultContext is RecordFault for code that holds the request context
// rather than the request. It does nothing when ctx carries no fault slot.
func RecordFaultContext(ctx context.Context, class string) {
	if fault, ok := ctx.Value(faultKey{}).(*string); ok {
		*fault = class
	}
}

type Pinger interface{ Ping(context.Context) error }

type Health struct {
	pool     Pinger
	timeout  time.Duration
	draining <-chan struct{}
}

func NewHealth(pool Pinger, timeout time.Duration, draining <-chan struct{}) http.Handler {
	return newRouter(pool, timeout, draining, nil)
}
func NewApp(pool Pinger, timeout time.Duration, draining <-chan struct{}, policy OriginPolicy) http.Handler {
	return NewAppWithRoutes(pool, timeout, draining, policy, nil)
}
func NewAppWithRoutes(pool Pinger, timeout time.Duration, draining <-chan struct{}, policy OriginPolicy, register func(chi.Router)) http.Handler {
	return NewAppWithUI(pool, timeout, draining, policy, register, nil)
}

// NewAppWithUI is NewAppWithRoutes plus an optional UI fallback handler. The
// fallback receives every request (any method) that matches no route, except
// under /api and /health, which keep the problem+json 404/405 responses.
func NewAppWithUI(pool Pinger, timeout time.Duration, draining <-chan struct{}, policy OriginPolicy, register func(chi.Router), ui http.Handler) http.Handler {
	return newAppWithUIAndLogger(pool, timeout, draining, policy, register, ui, slog.Default())
}

func NewAppWithLogger(pool Pinger, timeout time.Duration, draining <-chan struct{}, policy OriginPolicy, register func(chi.Router), logger *slog.Logger) http.Handler {
	return newAppWithUIAndLogger(pool, timeout, draining, policy, register, nil, logger)
}

func newAppWithUIAndLogger(pool Pinger, timeout time.Duration, draining <-chan struct{}, policy OriginPolicy, register func(chi.Router), ui http.Handler, logger *slog.Logger) http.Handler {

	config, err := newOriginConfig(policy)
	return newRouterWithLogger(pool, timeout, draining, originMiddlewareConfig(config, err), ui, logger, register)
}
func newRouter(pool Pinger, timeout time.Duration, draining <-chan struct{}, origin func(http.Handler) http.Handler, registers ...func(chi.Router)) http.Handler {
	return newRouterWithUI(pool, timeout, draining, origin, nil, registers...)
}

// reservedPrefixes are API, health and MCP surfaces. The exact segment and the
// segment followed by "/" are reserved, so unmatched requests there answer
// problem+json 404/405 and never fall back to the SPA. The boundary means
// /mcpx, /oauthy and /.well-knownz stay SPA paths.
var reservedPrefixes = []string{"/api", "/health", "/mcp", "/oauth", "/.well-known"}

func isReservedPath(p string) bool {
	for _, prefix := range reservedPrefixes {
		if p == prefix || strings.HasPrefix(p, prefix+"/") {
			return true
		}
	}
	return false
}

func newRouterWithUI(pool Pinger, timeout time.Duration, draining <-chan struct{}, origin func(http.Handler) http.Handler, ui http.Handler, registers ...func(chi.Router)) http.Handler {
	return newRouterWithLogger(pool, timeout, draining, origin, ui, slog.Default(), registers...)
}
func newRouterWithLogger(pool Pinger, timeout time.Duration, draining <-chan struct{}, origin func(http.Handler) http.Handler, ui http.Handler, logger *slog.Logger, registers ...func(chi.Router)) http.Handler {
	h := &Health{pool: pool, timeout: timeout, draining: draining}
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler { return requestMiddleware(next, logger) })
	if origin != nil {
		r.Use(origin)
	}
	// Set before registering routes so mounted sub-routers inherit these handlers.
	notFound := func(w http.ResponseWriter, r *http.Request) { writeProblem(w, http.StatusNotFound, "Not Found") }
	methodNotAllowed := func(w http.ResponseWriter, r *http.Request) {
		writeProblem(w, http.StatusMethodNotAllowed, "Method Not Allowed")
	}
	if ui != nil {
		serveUI := func(w http.ResponseWriter, r *http.Request) {
			if label, ok := r.Context().Value(routeLabelKey{}).(*string); ok {
				*label = "webui"
			}
			ui.ServeHTTP(w, r)
		}
		inner, innerMethod := notFound, methodNotAllowed
		notFound = func(w http.ResponseWriter, r *http.Request) {
			if isReservedPath(r.URL.Path) {
				inner(w, r)
				return
			}
			serveUI(w, r)
		}
		methodNotAllowed = func(w http.ResponseWriter, r *http.Request) {
			if isReservedPath(r.URL.Path) {
				innerMethod(w, r)
				return
			}
			serveUI(w, r)
		}
	}
	r.NotFound(notFound)
	r.MethodNotAllowed(methodNotAllowed)
	r.Get("/health/live", func(w http.ResponseWriter, r *http.Request) { writeStatus(w, http.StatusOK, "ok") })
	r.Get("/health/ready", h.ready)
	if len(registers) > 0 && registers[0] != nil {
		registers[0](r)
	}
	return r
}

func (h *Health) ready(w http.ResponseWriter, r *http.Request) {
	select {
	case <-h.draining:
		writeStatus(w, http.StatusServiceUnavailable, "unavailable")
		return
	default:
	}
	ctx, cancel := context.WithTimeout(r.Context(), h.timeout)
	defer cancel()
	if h.pool == nil || h.pool.Ping(ctx) != nil {
		writeStatus(w, http.StatusServiceUnavailable, "unavailable")
		return
	}
	select {
	case <-h.draining:
		writeStatus(w, http.StatusServiceUnavailable, "unavailable")
	default:
		writeStatus(w, http.StatusOK, "ok")
	}
}
func writeStatus(w http.ResponseWriter, code int, value string) {
	if code == http.StatusServiceUnavailable {
		writeProblem(w, code, "Service Unavailable")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(apimodel.StatusResponse{Status: value})
}

// WriteNotFound writes the problem+json 404 the router gives an unknown
// reserved path. Feature handlers use it for a disabled surface so that the
// response is byte-identical to an unknown path.
func WriteNotFound(w http.ResponseWriter) { writeProblem(w, http.StatusNotFound, "Not Found") }

func writeProblem(w http.ResponseWriter, code int, title string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(apimodel.Problem{Type: "about:blank", Title: title, Status: code})
}

func requestMiddleware(next http.Handler, logger *slog.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get("X-Request-ID")
		if !safeID.MatchString(id) {
			var b [16]byte
			if _, err := rand.Read(b[:]); err != nil {
				http.Error(w, "internal server error", http.StatusInternalServerError)
				return
			}
			id = hex.EncodeToString(b[:])
		}
		w.Header().Set("X-Request-ID", id)
		rw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		start := time.Now()
		label, fault := "", ""
		ctx := context.WithValue(r.Context(), routeLabelKey{}, &label)
		next.ServeHTTP(rw, r.WithContext(context.WithValue(ctx, faultKey{}, &fault)))
		route := label
		if route == "" {
			route = routePattern(r)
		}
		attrs := []any{"request_id", id, "method", r.Method, "route", route, "status", rw.status, "duration", time.Since(start)}
		if fault != "" {
			logger.Error("http request", append(attrs, "fault", fault)...)
			return
		}
		logger.Info("http request", attrs...)
	})
}

func routePattern(r *http.Request) string {
	if rc := chi.RouteContext(r.Context()); rc != nil {
		if pattern := rc.RoutePattern(); pattern != "" {
			return pattern
		}
	}
	return "unmatched"
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) { w.status = code; w.ResponseWriter.WriteHeader(code) }

// Unwrap lets http.ResponseController reach the underlying writer, so a
// handler that flushes (the MCP SDK's event stream) is not silently buffered.
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
