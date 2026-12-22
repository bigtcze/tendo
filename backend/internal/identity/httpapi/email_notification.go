package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// The email notification routes (#841). They are signed-in browser operations:
// the session cookie only, never an MCP bearer token, with the canonical Origin
// on writes (enforced by the global origin policy). Nothing here reads or writes
// another account's settings.
const (
	emailNotificationPath             = "/api/v1/notifications/email"
	emailNotificationVerificationPath = "/api/v1/notifications/email/verification"
	emailNotificationAddressPath      = "/api/v1/notifications/email/address"
	emailNotificationTestPath         = "/api/v1/notifications/email/test-messages"
	emailNotificationBodyLimit        = 4096
)

// Limits (#841). Each is its own bucket, so one route cannot drain another.
const (
	notificationSettingsPerUserPerMinute = 30
	notificationStartPerUserPer15Min     = 3
	notificationStartPerUserPerDay       = 10
	notificationStartPerDestPerHour      = 5
	notificationStartPerClientPerMinute  = 20
	notificationConfirmPerUserPerMinute  = 10
	notificationConfirmPerClientPerMin   = 30
	notificationTestPerUserPer15Min      = 3
	notificationTestPerClientPerMinute   = 20
)

const (
	notificationWindow15Min = 15 * time.Minute
	notificationWindowHour  = time.Hour
	notificationWindowDay   = 24 * time.Hour
)

var (
	notificationSettingsFields = map[string]httpx.Field{
		"enabled":         {Kind: httpx.KindBool, Required: true},
		"advanceReminder": {Kind: httpx.KindBool, Required: true},
		"language":        {Kind: httpx.KindString, Required: true},
	}
	notificationStartFields = map[string]httpx.Field{
		"address":  {Kind: httpx.KindString, Required: true},
		"language": {Kind: httpx.KindString, Required: true},
	}
	notificationConfirmFields = map[string]httpx.Field{
		"code": {Kind: httpx.KindString, Required: true},
	}
)

// emailNotificationService is the application surface the adapter needs.
type emailNotificationService interface {
	Read(ctx context.Context, userID string) (identity.EmailNotificationView, error)
	Update(ctx context.Context, userID string, next identity.EmailNotificationPreferences, expectedVersion int64) (identity.EmailNotificationView, error)
	StartVerification(ctx context.Context, userID, address, language string, admit identity.EmailNotificationAdmit) (identity.EmailNotificationView, error)
	ConfirmVerification(ctx context.Context, userID, code string) (identity.EmailNotificationView, error)
	SendTest(ctx context.Context, userID string, admit identity.EmailNotificationAdmit) error
}

// EmailNotificationHandler serves the account's email notification settings.
type EmailNotificationHandler struct {
	service  emailNotificationService
	sessions *SessionHandler
	// The client buckets run before the session lookup, so an unauthenticated
	// flood cannot reach the database.
	clientStart   *limiter
	clientConfirm *limiter
	clientTest    *limiter
	// Per-account buckets, spent after authentication and validation.
	userSettings    *limiter
	userStartWindow *limiter
	userStartDay    *limiter
	userConfirm     *limiter
	userTestWindow  *limiter
	// The destination bucket is spent only when a verification is about to be sent.
	destinationStart *limiter
}

// NewEmailNotification builds the handler. The limiters are per process, like the
// sibling routes; they reset on restart.
func NewEmailNotification(service emailNotificationService, sessions *SessionHandler) *EmailNotificationHandler {
	return &EmailNotificationHandler{
		service:          service,
		sessions:         sessions,
		clientStart:      newLimiter(notificationStartPerClientPerMinute),
		clientConfirm:    newLimiter(notificationConfirmPerClientPerMin),
		clientTest:       newLimiter(notificationTestPerClientPerMinute),
		userSettings:     newLimiter(notificationSettingsPerUserPerMinute),
		userStartWindow:  newWindowLimiter(notificationStartPerUserPer15Min, notificationWindow15Min),
		userStartDay:     newWindowLimiter(notificationStartPerUserPerDay, notificationWindowDay),
		userConfirm:      newLimiter(notificationConfirmPerUserPerMinute),
		userTestWindow:   newWindowLimiter(notificationTestPerUserPer15Min, notificationWindow15Min),
		destinationStart: newWindowLimiter(notificationStartPerDestPerHour, notificationWindowHour),
	}
}

// Register mounts the routes. Every route is cookie-authenticated.
func (h *EmailNotificationHandler) Register(r chi.Router) {
	r.With(h.sessions.RequireSession).Get(emailNotificationPath, h.read)
	r.With(h.sessions.RequireSession).Put(emailNotificationPath, h.update)
	r.With(h.limitClient(h.clientStart), h.sessions.RequireSession).Post(emailNotificationVerificationPath, h.start)
	r.With(h.limitClient(h.clientConfirm), h.sessions.RequireSession).Post(emailNotificationAddressPath, h.confirm)
	r.With(h.limitClient(h.clientTest), h.sessions.RequireSession).Post(emailNotificationTestPath, h.test)
}

// limitClient spends the per-address budget before authentication.
func (h *EmailNotificationHandler) limitClient(bucket *limiter) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			key := clientIP(r)
			if !bucket.admitAttempt(key) {
				notificationRateLimited(w, bucket, key)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func (h *EmailNotificationHandler) read(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.userID(r)
	if !ok {
		h.unauthenticated(w)
		return
	}
	view, err := h.service.Read(r.Context(), userID)
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	writeNotificationView(w, http.StatusOK, view)
}

func (h *EmailNotificationHandler) update(w http.ResponseWriter, r *http.Request) {
	expected, ok := httpx.ParseIfMatch(w, r)
	if !ok {
		return
	}
	body, ok := httpx.ReadObject(w, r, notificationSettingsFields, emailNotificationBodyLimit)
	if !ok {
		return
	}
	userID, ok := h.userID(r)
	if !ok {
		h.unauthenticated(w)
		return
	}
	if !h.userSettings.admitAttempt(userID) {
		notificationRateLimited(w, h.userSettings, userID)
		return
	}
	language, ok := body["language"].(string)
	if !ok {
		httpx.ValidationProblemResponse(w, "language", "invalid_value")
		return
	}
	next := identity.EmailNotificationPreferences{
		Enabled:         body["enabled"].(bool),
		AdvanceReminder: body["advanceReminder"].(bool),
		Language:        language,
	}
	view, err := h.service.Update(r.Context(), userID, next, expected)
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	writeNotificationView(w, http.StatusOK, view)
}

func (h *EmailNotificationHandler) start(w http.ResponseWriter, r *http.Request) {
	body, ok := httpx.ReadObject(w, r, notificationStartFields, emailNotificationBodyLimit)
	if !ok {
		return
	}
	userID, ok := h.userID(r)
	if !ok {
		h.unauthenticated(w)
		return
	}
	address, _ := body["address"].(string)
	language, _ := body["language"].(string)
	// The send budgets are spent inside admit, which the service calls only after
	// the address and language are valid and outbound email is available. An
	// invalid request or a disabled installation never spends them.
	admit := func(destination string) error {
		if !h.userStartWindow.admitAttempt(userID) {
			return &notificationLimitError{limiter: h.userStartWindow, key: userID}
		}
		if !h.userStartDay.admitAttempt(userID) {
			return &notificationLimitError{limiter: h.userStartDay, key: userID}
		}
		// Mailboxes almost never differ by letter case, so case variants of one
		// address share its budget.
		mailbox := strings.ToLower(destination)
		if !h.destinationStart.admitAttempt(mailbox) {
			return &notificationLimitError{limiter: h.destinationStart, key: mailbox}
		}
		return nil
	}
	view, err := h.service.StartVerification(r.Context(), userID, address, language, admit)
	logNotificationSend(r, userID, "verification", err)
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	writeNotificationView(w, http.StatusAccepted, view)
}

func (h *EmailNotificationHandler) confirm(w http.ResponseWriter, r *http.Request) {
	body, ok := httpx.ReadObject(w, r, notificationConfirmFields, emailNotificationBodyLimit)
	if !ok {
		return
	}
	userID, ok := h.userID(r)
	if !ok {
		h.unauthenticated(w)
		return
	}
	if !h.userConfirm.admitAttempt(userID) {
		notificationRateLimited(w, h.userConfirm, userID)
		return
	}
	code, _ := body["code"].(string)
	view, err := h.service.ConfirmVerification(r.Context(), userID, code)
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	writeNotificationView(w, http.StatusOK, view)
}

// test takes no request body, like the other bodyless session routes: the body
// is not read at all, so no Content-Type or JSON shape can change the answer.
func (h *EmailNotificationHandler) test(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.userID(r)
	if !ok {
		h.unauthenticated(w)
		return
	}
	// Spent inside admit: a missing verified destination or disabled outbound
	// email answers first and never uses the test budget.
	admit := func(string) error {
		if !h.userTestWindow.admitAttempt(userID) {
			return &notificationLimitError{limiter: h.userTestWindow, key: userID}
		}
		return nil
	}
	err := h.service.SendTest(r.Context(), userID, admit)
	logNotificationSend(r, userID, "test", err)
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

// notificationLimitError carries the limiter that refused, and the key it
// refused, so the response reports that bucket's own window.
type notificationLimitError struct {
	limiter *limiter
	key     string
}

func (e *notificationLimitError) Error() string { return "notification send rate limited" }

// userID returns the signed-in account. RequireSession is cookie-only, so an MCP
// token never reaches these handlers.
func (h *EmailNotificationHandler) userID(r *http.Request) (string, bool) {
	info, ok := SessionFromContext(r.Context())
	if !ok || info.Principal.UserID == "" {
		return "", false
	}
	return info.Principal.UserID, true
}

func (h *EmailNotificationHandler) unauthenticated(w http.ResponseWriter) {
	h.sessions.clear(w)
	problem(w, http.StatusUnauthorized, "unauthenticated")
}

func (h *EmailNotificationHandler) writeError(w http.ResponseWriter, r *http.Request, err error) {
	var validation *identity.ValidationError
	var limited *notificationLimitError
	switch {
	case errors.Is(err, identity.ErrUnauthenticated):
		h.unauthenticated(w)
	case errors.Is(err, identity.ErrEmailNotificationVersionStale):
		problem(w, http.StatusPreconditionFailed, "precondition_failed")
	case errors.Is(err, identity.ErrEmailNotificationInvalidLanguage):
		httpx.ValidationProblemResponse(w, "language", "invalid_value")
	case errors.Is(err, identity.ErrEmailNotificationInvalidAddress):
		httpx.ValidationProblemResponse(w, "address", "invalid_value")
	case errors.Is(err, identity.ErrEmailNotificationCodeInvalid):
		httpx.ValidationProblemResponse(w, "code", "invalid_or_expired")
	case errors.Is(err, identity.ErrEmailNotificationUnavailable):
		problem(w, http.StatusConflict, "email_unavailable")
	case errors.Is(err, identity.ErrEmailNotificationNoDestination):
		problem(w, http.StatusConflict, "verified_address_required")
	case errors.As(err, &limited):
		notificationRateLimited(w, limited.limiter, limited.key)
	case errors.Is(err, identity.ErrEmailDeliveryFailed):
		problem(w, http.StatusServiceUnavailable, "email_delivery_failed")
	case errors.As(err, &validation):
		httpx.ValidationProblemResponse(w, validation.Field, validation.Code)
	default:
		httpx.RecordFault(r, "email_notification")
		problem(w, http.StatusServiceUnavailable, "unavailable")
	}
}

// logNotificationSend records the outcome of one outbound message: sent, or
// failed with the SMTP stage and reply code. Requests refused before any send
// (validation, availability, budget) are not sends and are not logged here. The
// address, the code, the message text and the server reply are never logged.
func logNotificationSend(r *http.Request, userID, kind string, err error) {
	if err == nil {
		slog.InfoContext(r.Context(), "email notification sent", "user_id", userID, "kind", kind, "outcome", "sent")
		return
	}
	if !errors.Is(err, identity.ErrEmailDeliveryFailed) {
		return
	}
	stage, code := "unknown", 0
	var sendErr *email.Error
	if errors.As(err, &sendErr) {
		stage, code = sendErr.Stage, sendErr.Code
	}
	slog.WarnContext(r.Context(), "email notification delivery failed", "user_id", userID, "kind", kind, "outcome", "failed", "stage", stage, "reply_code", code)
}

// notificationRateLimited writes 429 with the Retry-After of the bucket that
// refused, rounded up to whole seconds so the client never retries early. The
// floor is one second.
func notificationRateLimited(w http.ResponseWriter, bucket *limiter, key string) {
	w.Header().Set("Retry-After", strconv.FormatInt(retryAfterSeconds(bucket.retryAfter(key)), 10))
	httpx.ProblemResponse(w, http.StatusTooManyRequests, "rate_limited")
}

// retryAfterSeconds rounds a positive duration up to whole seconds, with a floor
// of one second. Rounding down would tell the client to return too early.
func retryAfterSeconds(d time.Duration) int64 {
	seconds := int64((d + time.Second - 1) / time.Second)
	if seconds < 1 {
		return 1
	}
	return seconds
}

func writeNotificationView(w http.ResponseWriter, status int, view identity.EmailNotificationView) {
	w.Header().Set("ETag", httpx.ETag(view.Version))
	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, status, notificationViewJSON(view))
}

type notificationDestinationJSON struct {
	Address string `json:"address"`
	Source  string `json:"source"`
}

type notificationPendingJSON struct {
	Address   string `json:"address"`
	ExpiresAt string `json:"expiresAt"`
}

type notificationSettingsJSON struct {
	Available           bool                         `json:"available"`
	Enabled             bool                         `json:"enabled"`
	AdvanceReminder     bool                         `json:"advanceReminder"`
	Language            string                       `json:"language"`
	Destination         *notificationDestinationJSON `json:"destination,omitempty"`
	PendingVerification *notificationPendingJSON     `json:"pendingVerification,omitempty"`
}

func notificationViewJSON(view identity.EmailNotificationView) notificationSettingsJSON {
	out := notificationSettingsJSON{
		Available:       view.Available,
		Enabled:         view.Preferences.Enabled,
		AdvanceReminder: view.Preferences.AdvanceReminder,
		Language:        view.Preferences.Language,
	}
	if view.Destination != nil {
		out.Destination = &notificationDestinationJSON{Address: view.Destination.Address, Source: view.Destination.Source}
	}
	if view.Pending != nil {
		out.PendingVerification = &notificationPendingJSON{
			Address:   view.Pending.Address,
			ExpiresAt: view.Pending.ExpiresAt.UTC().Format(time.RFC3339),
		}
	}
	return out
}
