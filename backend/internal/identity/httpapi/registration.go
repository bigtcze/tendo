package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
	"github.com/bigtcze/tendo/backend/internal/platform/security"
	"github.com/go-chi/chi/v5"
)

type registrationService interface {
	Available(context.Context) (bool, error)
	Register(context.Context, identity.RegistrationInput) (string, error)
	CompleteOnboarding(context.Context, string, household.Bootstrap) (string, error)
}

type RegistrationHandler struct {
	service  registrationService
	sessions *SessionHandler
	limiter  *limiter
}

// NewRegistration builds the public registration handler. The session handler
// supplies the cookie policy and the authenticated onboarding routes.
func NewRegistration(s registrationService, sessions *SessionHandler) *RegistrationHandler {
	return &RegistrationHandler{service: s, sessions: sessions, limiter: newLimiter(5)}
}

func (h *RegistrationHandler) Register(r chi.Router) {
	r.Get("/api/v1/auth/registration", h.status)
	r.Post("/api/v1/auth/registration", h.create)
	// Onboarding must reach a pending account, so it authenticates without the
	// onboarding refusal. Every other route keeps the default refusal.
	r.Put("/api/v1/auth/registration/household", h.onboard)
}

func (h *RegistrationHandler) status(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	enabled, err := h.service.Available(ctx)
	if err != nil {
		problem(w, 503, "unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]bool{"enabled": enabled})
}

// create registers a new account and signs it in. Refused registrations and
// setup-required installations answer 404 with the code registration_disabled.
func (h *RegistrationHandler) create(w http.ResponseWriter, r *http.Request) {
	if !h.limiter.admitAttempt(clientIP(r)) {
		w.Header().Set("Retry-After", "60")
		problem(w, 429, "rate_limited")
		return
	}
	values, ok := httpx.ReadObject(w, r, map[string]httpx.Field{
		"login":    {Kind: httpx.KindString, Required: true},
		"password": {Kind: httpx.KindString, Required: true},
	}, 4096)
	if !ok {
		return
	}
	input := identity.RegistrationInput{Login: stringField(values, "login"), Password: stringField(values, "password")}
	_, err := h.service.Register(r.Context(), input)
	switch {
	case errors.Is(err, identity.ErrRegistrationDisabled):
		problem(w, 404, "registration_disabled")
		return
	case errors.Is(err, security.ErrPasswordWorkLimit):
		w.Header().Set("Retry-After", "60")
		problem(w, 429, "rate_limited")
		return
	case errors.Is(err, identity.ErrLoginUnavailable):
		problem(w, 409, "login_unavailable")
		return
	}
	var validation *identity.ValidationError
	if errors.As(err, &validation) {
		httpx.ValidationProblemResponse(w, validation.Field, validation.Code)
		return
	}
	if err != nil {
		problem(w, 503, "unavailable")
		return
	}
	// The new account signs in with the password it just set, through the same
	// session creation path as a normal login.
	session, err := h.sessions.service.Login(r.Context(), input.Login, input.Password)
	if err != nil {
		problem(w, 503, "unavailable")
		return
	}
	h.sessions.setCookie(w, session.Token, int(identity.SessionLifetime/time.Second))
	w.Header().Set("Location", "/api/v1/session")
	writeJSON(w, 201, sessionResponse(session.Principal, session.ExpiresAt, session.SignInMethod))
}

// onboard creates the first household of a pending account. The session is
// read without the onboarding refusal, so only this route and session routes
// can reach a pending account.
func (h *RegistrationHandler) onboard(w http.ResponseWriter, r *http.Request) {
	info, ok := h.sessions.authenticateAllowingOnboarding(w, r)
	if !ok {
		return
	}
	values, ok := httpx.ReadObject(w, r, map[string]httpx.Field{
		"householdName": {Kind: httpx.KindString, Required: true},
		"timezone":      {Kind: httpx.KindString, Required: true},
	}, 4096)
	if !ok {
		return
	}
	householdID, err := h.service.CompleteOnboarding(r.Context(), info.Principal.UserID, household.Bootstrap{
		Name:     stringField(values, "householdName"),
		Timezone: stringField(values, "timezone"),
	})
	switch {
	case errors.Is(err, identity.ErrOnboardingComplete):
		problem(w, 409, "onboarding_complete")
		return
	case errors.Is(err, identity.ErrUnauthenticated):
		h.sessions.clear(w)
		problem(w, 401, "unauthenticated")
		return
	}
	var validation *identity.ValidationError
	if errors.As(err, &validation) {
		httpx.ValidationProblemResponse(w, validation.Field, validation.Code)
		return
	}
	if err != nil {
		problem(w, 503, "unavailable")
		return
	}
	// The principal was read before the household existed: name the new household as the default, and clear the
	// obligation, so the returned session is the one the app continues with.
	info.Principal.OnboardingRequired = false
	info.Principal.DefaultHouseholdID = householdID
	writeJSON(w, 200, sessionResponse(info.Principal, info.ExpiresAt, info.SignInMethod))
}
