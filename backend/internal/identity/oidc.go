package identity

import (
	"context"
	"crypto/rand"
	"errors"
	"net/url"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/security"
)

type OIDCPurpose string

const (
	OIDCPurposeLogin OIDCPurpose = "login"
	OIDCPurposeLink  OIDCPurpose = "link"
)

type OIDCCode string

const (
	OIDCCancelled            OIDCCode = "cancelled"
	OIDCInvalidFlow          OIDCCode = "invalid_flow"
	OIDCIdentityNotLinked    OIDCCode = "identity_not_linked"
	OIDCIdentityConflict     OIDCCode = "identity_conflict"
	OIDCSessionChanged       OIDCCode = "session_changed"
	OIDCAuthenticationFailed OIDCCode = "authentication_failed"
	OIDCUnavailable          OIDCCode = "unavailable"
)

var (
	ErrOIDCDisabled        = errors.New("oidc disabled")
	ErrOIDCUnavailable     = errors.New("oidc unavailable")
	ErrOIDCConflict        = errors.New("oidc identity conflict")
	ErrOIDCInvalidPurpose  = errors.New("invalid OIDC purpose")
	ErrOIDCAlreadySignedIn = errors.New("already signed in")
	ErrOIDCPendingNotFound = errors.New("OIDC pending login not found")
	// ErrOIDCPendingExhausted keeps the uniform invalid_credentials answer but
	// tells the transport that the pending row was deleted, so its cookie must
	// be cleared too.
	ErrOIDCPendingExhausted      = errors.Join(ErrInvalidCredentials, errors.New("OIDC pending login exhausted"))
	ErrOIDCAccountNotDiscardable = errors.New("OIDC account not discardable")
	// ErrOIDCSessionChanged: the initiating session ended before the link committed.
	ErrOIDCSessionChanged       = errors.New("oidc initiating session changed")
	ErrOIDCProviderUnavailable  = errors.New("OIDC provider unavailable")
	ErrOIDCAuthenticationFailed = errors.New("OIDC authentication failed")
)

// OIDCVerifiedIdentity is the pinned issuer's verified subject plus, when the
// ID token proved it, the canonical email address. Email is empty unless
// EmailVerified is true.
type OIDCVerifiedIdentity struct {
	Issuer, Subject string
	Email           string
	EmailVerified   bool
	// Profile holds the optional profile claims of the verified ID token. Only
	// the login derivation reads it; it is never stored as-is.
	Profile OIDCProfile
}

// OIDCProfile is the subset of profile claims used to suggest a login for a new
// account. Each field is empty when the claim is absent or not a string.
type OIDCProfile struct {
	GivenName, FamilyName, Name, PreferredUsername string
}
type OIDCFlow struct {
	StateHash, BrowserTokenHash           []byte
	PreviousBrowserTokenHash              []byte
	Issuer, ClientID, Nonce, PKCEVerifier string
	Purpose                               OIDCPurpose
	UserID, SessionID                     string
	InviteTokenHash                       []byte
	CreatedAt, ExpiresAt                  time.Time
}
type OIDCStartParams struct {
	Purpose              OIDCPurpose
	Principal            Principal
	Session              SessionInfo
	CurrentPassword      string
	PreviousBrowserToken string
	// InvitationToken is an optional invitation to carry across the provider
	// round trip. Only its digest is stored; it must reference a pending
	// invitation.
	InvitationToken string
}
type OIDCAuthorizationParams struct {
	Issuer, ClientID, RedirectURL, State, Nonce, PKCEVerifier string
	Purpose                                                   OIDCPurpose
}
type OIDCExchangeParams struct{ Code, RedirectURL, PKCEVerifier, Nonce, CallbackIssuer string }
type OIDCProvider interface {
	AuthorizationURL(context.Context, OIDCAuthorizationParams) (string, error)
	Exchange(context.Context, OIDCExchangeParams) (OIDCVerifiedIdentity, error)
}
type OIDCRepository interface {
	InsertFlow(context.Context, OIDCFlow) error
	ConsumeFlow(context.Context, []byte, []byte, time.Time, string, string) (OIDCFlow, error)
	FindSession(context.Context, []byte, time.Time) (SessionInfo, error)
	FindCredential(context.Context, string) (string, error)
	FindLogin(context.Context, string) (LoginRecord, error)
	LinkAndCreateSession(context.Context, OIDCFlow, OIDCVerifiedIdentity, NewSession, []byte) (string, error)
	Linked(context.Context, string, string) (bool, error)
	ResolveLogin(context.Context, OIDCLoginRequest) (OIDCLoginOutcome, error)
	ReadPendingLogin(context.Context, []byte, time.Time, string, string) (OIDCPendingStatus, error)
	CreatePendingAccount(context.Context, OIDCPendingAccountParams) (OIDCPendingAccountOutcome, error)
	LinkPendingAccount(context.Context, OIDCPendingLinkParams) (OIDCPendingLinkOutcome, error)
	RecordPendingFailure(context.Context, []byte, time.Time) (bool, error)
	CancelPendingLogin(context.Context, []byte) error
	DiscardOIDCAccount(context.Context, OIDCDiscardParams) (OIDCPendingStatus, error)
	FindPendingInvitation(context.Context, []byte, time.Time) (bool, error)
}
type OIDCService struct {
	repo                                     OIDCRepository
	provider                                 OIDCProvider
	clock                                    func() time.Time
	random                                   func([]byte) error
	issuer, clientID, displayName, publicURL string
	verifyPassword                           func(string, string) error
	dummyPasswordHash                        string
	// algorithm digests every OIDC application token (TENDO_TOKEN_DIGEST).
	algorithm security.TokenDigest
}

// SetTokenDigest selects the application-token digest for OIDC flows, pending
// handles and the sessions they create (TENDO_TOKEN_DIGEST).
func (s *OIDCService) SetTokenDigest(algorithm security.TokenDigest) { s.algorithm = algorithm }

type OIDCStartResult struct{ AuthorizationURL, BrowserToken string }
type OIDCCallbackResult struct {
	Destination  string
	Code         OIDCCode
	SessionToken string
	// ActivityUserID names the account whose signed-in caller completed an
	// account link and received a new session. It is set only on that success
	// (ADR 0030); a login, a continuation or a refusal leaves it empty.
	ActivityUserID string
	// PendingToken is the raw continuation handle. It is delivered only as an
	// HttpOnly cookie by the transport layer.
	PendingToken string
}

// A service is constructed only when OIDC is enabled; disabled mode is represented by a nil service.
func NewOIDCService(
	repo OIDCRepository,
	provider OIDCProvider,
	issuer, clientID, displayName, publicURL string,
	clock func() time.Time,
	random func([]byte) error,
	verifyPassword func(string, string) error,
) (*OIDCService, error) {
	if repo == nil || provider == nil || issuer == "" || clientID == "" {
		return nil, errors.New("OIDC dependencies and configuration are required")
	}
	if clock == nil {
		clock = time.Now
	}
	if random == nil {
		random = func(b []byte) error { _, e := rand.Read(b); return e }
	}
	if verifyPassword == nil {
		return nil, errors.New("password verifier is required")
	}
	dummyHash, err := sharedDummyHash()
	if err != nil {
		return nil, errors.New("OIDC password verification initialization failed")
	}
	return &OIDCService{
		repo: repo, provider: provider, issuer: issuer, clientID: clientID,
		displayName: displayName, publicURL: publicURL, clock: clock,
		random: random, verifyPassword: verifyPassword, dummyPasswordHash: dummyHash,
	}, nil
}
func (s *OIDCService) Status() (bool, string) { return true, s.displayName }
func (s *OIDCService) Linked(ctx context.Context, userID string) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, oidcOperationBudget)
	defer cancel()
	return s.repo.Linked(ctx, userID, s.issuer)
}

const OIDCOperationBudget = 5 * time.Second
const oidcOperationBudget = OIDCOperationBudget

func (s *OIDCService) Start(ctx context.Context, p OIDCStartParams) (OIDCStartResult, error) {
	ctx, cancel := context.WithTimeout(ctx, oidcOperationBudget)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return OIDCStartResult{}, ErrOIDCUnavailable
	}
	flow, state, browser, err := s.prepareStartFlow(ctx, p)
	if err != nil {
		return OIDCStartResult{}, err
	}
	return s.authorizeAndPersist(ctx, p, flow, state, browser)
}
func (s *OIDCService) Callback(ctx context.Context, params url.Values, browserToken, currentSessionToken string) (OIDCCallbackResult, error) {
	ctx, cancel := context.WithTimeout(ctx, oidcOperationBudget)
	defer cancel()
	parsed, ok := parseCallback(params, browserToken)
	if !ok {
		return invalidCallback(), nil
	}
	flow, err := s.repo.ConsumeFlow(ctx, s.digest(parsed.state), s.digest(parsed.browser), s.clock().UTC(), s.issuer, s.clientID)
	if errors.Is(err, ErrNotFound) {
		return invalidCallback(), nil
	}
	if err != nil {
		return failure(OIDCPurposeLogin, OIDCUnavailable), nil
	}
	if parsed.providerError != "" {
		return failure(flow.Purpose, OIDCCancelled), nil
	}
	if parsed.code == "" {
		return failure(flow.Purpose, OIDCInvalidFlow), nil
	}
	if result, rejected := s.checkCallbackSession(ctx, flow, currentSessionToken); rejected {
		return result, nil
	}
	verified, err := s.exchangeCallback(ctx, flow, parsed)
	if err != nil {
		return failure(flow.Purpose, exchangeFailureCode(err)), nil
	}
	if flow.Purpose == OIDCPurposeLink {
		return s.issueCallbackSession(ctx, flow, verified, flow.UserID, currentSessionToken)
	}
	return s.loginCallback(ctx, flow, verified), nil
}
func failure(p OIDCPurpose, c OIDCCode) OIDCCallbackResult {
	dest := "/login"
	if p == OIDCPurposeLink {
		dest = "/account"
	}
	return OIDCCallbackResult{Destination: dest + "#oidcError=" + string(c), Code: c}
}

// digest is the application-token digest: the operator-selected TENDO_TOKEN_DIGEST
// algorithm. Every OIDC credential (state, browser, session, invitation, pending
// handle) is digested here, so one switch covers the whole flow.
func (s *OIDCService) digest(v []byte) []byte { return s.algorithm.Sum(v) }
