using System.Reflection;
using System.Text.Json.Serialization;

namespace GermanWorldClub.Shared.Contracts;

/// <summary>
/// One RFC 9457 problem type. Clients branch on <see cref="Type"/>, never on
/// <c>detail</c> — <c>detail</c> is specific to one occurrence and may change.
/// </summary>
public sealed record Problem(string Type, string Title, int Status);

/// <summary>
/// An RFC 9457 problem as it appears on the wire. <c>Detail</c> is deliberately
/// present and deliberately never branched on.
/// </summary>
public sealed record ProblemResponse(
    [property: JsonPropertyName("type")] string Type,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("status")] int Status,
    [property: JsonPropertyName("detail"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Detail = null,
    [property: JsonPropertyName("instance"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Instance = null);

/// <summary>
/// Every problem type the API can return. These URIs are identifiers, not
/// fetchable pages, but they are the stable key every client branches on, so
/// the namespace must be the CURRENT club domain (renamed from
/// german-emirates-club.com when the platform settled on German World Club).
/// </summary>
public static class Problems
{
    private const string Base = "https://german-world-club.com/problems";

    // --- Validation ---------------------------------------------------------
    public static readonly Problem ValidationFailed = new($"{Base}/validation-failed", "Validation failed", 400);

    // --- Authentication -----------------------------------------------------
    public static readonly Problem InvalidCredentials = new($"{Base}/invalid-credentials", "Invalid credentials", 401);
    public static readonly Problem InvalidOtp = new($"{Base}/invalid-otp", "Invalid one-time code", 401);
    public static readonly Problem OtpExpired = new($"{Base}/otp-expired", "One-time code expired", 410);
    public static readonly Problem OtpAttemptsExceeded = new($"{Base}/otp-attempts-exceeded", "Too many attempts", 429);

    /// <summary>
    /// Registration step 3: the applicant changed their email or mobile number to
    /// one another member already has. Said plainly, so they can pick another —
    /// a deliberate difference from /onboarding/register, which never reveals a
    /// taken email address. Only an applicant holding a pending verification
    /// code can ask, and the route is rate-limited.
    /// </summary>
    public static readonly Problem EmailInUse = new($"{Base}/email-in-use", "Email address already in use", 409);

    /// <summary>
    /// A mobile number belongs to one member (migration 031); registration and
    /// the step-3 change both refuse one in use.
    /// </summary>
    public static readonly Problem MobileInUse = new($"{Base}/mobile-in-use", "Mobile number already in use", 409);

    // Feature 031: the number is not a mobile number that exists, or the SMS provider
    // refused it as a destination. Retrying the same number can never work, which is
    // why this is a 422 and not the 503 an outage gets.
    public static readonly Problem InvalidMobile = new($"{Base}/invalid-mobile", "Invalid mobile number", 422);

    /// <summary>
    /// The club does not send SMS to this number's country (or +1 area): the
    /// sanctions denylist, a non-US +1 number, or a country outside the allowlist.
    /// Retrying changes nothing — only a different number does — which is why it
    /// is a 422 and not the 503 of a provider outage (integrations/sms-country-policy).
    /// </summary>
    public static readonly Problem SmsDestinationNotAllowed = new($"{Base}/sms-destination-not-allowed", "SMS not available for this number", 422);

    public static readonly Problem InvalidRefreshToken = new($"{Base}/invalid-refresh-token", "Invalid refresh token", 401);

    /// <summary>
    /// A password-reset link that is unknown, already consumed or expired.
    ///
    /// Distinct from <see cref="InvalidRefreshToken"/>: an invalid refresh token
    /// means the session is over and sign-in is the remedy, while an invalid
    /// reset link means the link is stale and a NEW link is the remedy.
    ///
    /// The three causes are deliberately one type. Distinguishing "expired" from
    /// "already used" from "never existed" would tell an attacker which reset
    /// tokens have existed.
    /// </summary>
    public static readonly Problem InvalidResetToken = new($"{Base}/invalid-reset-token", "Invalid reset link", 401);

    public static readonly Problem SessionRevoked = new($"{Base}/session-revoked", "Session revoked", 401);
    public static readonly Problem Unauthenticated = new($"{Base}/unauthenticated", "Authentication required", 401);

    // --- Account state (§3.2) -----------------------------------------------
    public static readonly Problem AccountLocked = new($"{Base}/account-locked", "Account locked", 403);
    public static readonly Problem AccountInactive = new($"{Base}/account-inactive", "Account inactive", 403);
    public static readonly Problem MembershipEnded = new($"{Base}/membership-ended", "Membership ended", 403);
    public static readonly Problem ProfileIncomplete = new($"{Base}/profile-incomplete", "Profile incomplete", 403);
    public static readonly Problem ApprovalPending = new($"{Base}/approval-pending", "Approval pending", 403);

    /// <summary>
    /// Staff reviewed the application and refused it (§6.1). Distinct from
    /// <see cref="ApprovalPending"/> because the remedy is the opposite: waiting
    /// helps a pending applicant and changes nothing for a denied one.
    /// </summary>
    public static readonly Problem ApplicationDenied = new($"{Base}/application-denied", "Application denied", 403);

    /// <summary>
    /// Phase 2 profiling (013): approved but the mandatory questionnaire is not
    /// finished yet. Distinct from <see cref="ApprovalPending"/> — the remedy is
    /// answering the profiling routes, not waiting on staff.
    /// </summary>
    public static readonly Problem ProfilingIncomplete = new($"{Base}/profiling-incomplete", "Profiling incomplete", 403);

    /// <summary>
    /// POST /profiling/submit with an applicable question still unanswered.
    /// A 409 rather than a validation failure: nothing about the request is
    /// wrong, the stored answers are not ready. The client moves the member to
    /// the first missing step instead of showing the refusal.
    /// </summary>
    public static readonly Problem ProfilingAnswersMissing = new($"{Base}/profiling-answers-missing", "Profiling answers missing", 409);

    // --- Authorization ------------------------------------------------------
    public static readonly Problem InsufficientPermission = new($"{Base}/insufficient-permission", "Insufficient permission", 403);

    /// <summary>
    /// A cookie-borne state-changing request arrived without a usable CSRF token.
    ///
    /// Distinct from <see cref="InsufficientPermission"/>: missing permission is
    /// final, while a missing or stale CSRF token is fixed by fetching a fresh one
    /// and retrying — and a client cannot tell them apart without branching on
    /// <c>detail</c>, which contracts/http-conventions.md forbids.
    /// </summary>
    public static readonly Problem CsrfTokenInvalid = new($"{Base}/csrf-token-invalid", "CSRF token missing or invalid", 403);

    public static readonly Problem CannotManageAdmin = new($"{Base}/cannot-manage-admin", "Cannot manage an administrator", 403);

    // Feature 028. Three refusals about administrator accounts that a console must
    // tell apart (it translates on type, never on detail): not yours to manage,
    // your own account, and the last one standing.
    public static readonly Problem CannotChangeSelf = new($"{Base}/cannot-change-self", "Cannot change your own account", 403);
    public static readonly Problem LastSuperadmin = new($"{Base}/last-superadmin", "Last superadmin", 409);
    public static readonly Problem PermissionRequired = new($"{Base}/permission-required", "Permission required", 403);

    // --- Resources ----------------------------------------------------------
    public static readonly Problem NotFound = new($"{Base}/not-found", "Not found", 404);
    public static readonly Problem Gone = new($"{Base}/gone", "Gone", 410);
    public static readonly Problem Conflict = new($"{Base}/conflict", "Conflict", 409);

    // --- Events (§4) --------------------------------------------------------
    // Three types rather than one Conflict, because a client does three
    // different things: show "sold out", show when registration opens, or show
    // the registration the member already has.
    public static readonly Problem EventFull = new($"{Base}/event-full", "Event full", 409);
    public static readonly Problem RegistrationClosed = new($"{Base}/registration-closed", "Registration not open", 409);
    public static readonly Problem AlreadyRegistered = new($"{Base}/already-registered", "Already registered", 409);

    // --- Profiles and threads (010) -----------------------------------------
    /// <summary>
    /// Authoring in Threads needs a handle, because mentions resolve against
    /// handles and a member without one could not be mentioned in replies to
    /// their own post. 403 like <see cref="ProfileIncomplete"/>, whose remedy is
    /// the same shape: finish the profile, then retry.
    /// </summary>
    public static readonly Problem HandleRequired = new($"{Base}/handle-required", "Handle required", 403);

    /// <summary>
    /// Distinct from <see cref="ValidationFailed"/>: the handle is fine, the
    /// timing is not, and the remedy is waiting until <c>handleChangeableAt</c>,
    /// not editing it.
    /// </summary>
    public static readonly Problem HandleChangeTooSoon = new($"{Base}/handle-change-too-soon", "Handle changed too recently", 409);

    // --- Push notifications (011) -------------------------------------------
    /// <summary>
    /// A rehearsal with nobody on the test list. Refused rather than accepted as
    /// a notification to zero devices, because "sent" with nothing arriving is
    /// exactly the result that leads staff to broadcast untested.
    /// </summary>
    public static readonly Problem PushNoTestRecipients = new($"{Base}/push/no-test-recipients", "No test recipients", 409);

    /// <summary>
    /// The clientRef was already used for a *different* message. Answering with
    /// the earlier notification would silently drop the new one, so it is
    /// refused; the console makes a new ref and asks staff to send again.
    /// </summary>
    public static readonly Problem PushIdempotencyConflict = new($"{Base}/push/idempotency-conflict", "Reference already used", 409);

    // --- Quotas vs. rate limits ---------------------------------------------
    // 429 is a transport limit: retry later and it will work.
    // 422 is a business quota: retrying changes nothing until state changes.
    // A client shown 429 for an exhausted invitation quota would retry forever.
    public static readonly Problem RateLimited = new($"{Base}/rate-limited", "Too many requests", 429);
    public static readonly Problem QuotaExceeded = new($"{Base}/quota-exceeded", "Quota exceeded", 422);

    // A category that does not allow this mode — a member offering a job
    // (feature 021). 422 like a quota: the request is well formed and the member
    // may post, so neither 400 (field errors) nor 403 (permission-required) says
    // what happened, and retrying changes nothing. Named for the general rule so
    // a later narrowing reuses it.
    public static readonly Problem MarketplaceModeNotAllowed = new($"{Base}/marketplace/mode-not-allowed", "Mode not allowed for this category", 422);

    // The owner asked to change a listing that is no longer theirs to change:
    // sold, filled, withdrawn, or disabled by staff (feature 037). 409 because
    // the request is well formed and the listing exists; its *state* is what
    // refuses. Only ever shown to the owner — anyone else gets the 404 an absent
    // id gets, so this never confirms that a listing exists.
    public static readonly Problem MarketplaceNotEditable = new($"{Base}/marketplace/not-editable", "This listing can no longer be edited", 409);

    // --- Merchant stores and offers (feature 035) ---------------------------
    public static readonly Problem StoreExists = new($"{Base}/offers/store-exists", "This organisation already has a store", 409);
    public static readonly Problem StoreNotFound = new($"{Base}/offers/store-not-found", "No store yet", 404);
    // 409 like a state conflict: the request is fine, the store's state refuses it.
    public static readonly Problem StoreInactive = new($"{Base}/offers/store-inactive", "The store is deactivated", 409);
    public static readonly Problem OfferCategoryRequired = new($"{Base}/offers/category-required", "Choose a category for the offer", 422);
    public static readonly Problem OfferMediaLimit = new($"{Base}/offers/media-limit", "Too many media items", 422);
    // Choosing a main item that is not one of the offer's own (feature 042). 422: the request is well formed, the offer refuses it.
    public static readonly Problem OfferMediaNotAttached = new($"{Base}/offers/media-not-attached", "That file is not part of this offer", 422);
    // 409: retrying changes nothing until the stock changes.
    public static readonly Problem OfferSoldOut = new($"{Base}/offers/sold-out", "No units of this offer remain", 409);
    public static readonly Problem PerPersonLimitReached = new($"{Base}/offers/per-person-limit-reached", "Already redeemed the most this offer allows", 409);
    // A merchant redeeming its own organisation's offer would inflate its own report.
    public static readonly Problem OwnOffer = new($"{Base}/offers/own-offer", "An organisation cannot redeem its own offer", 422);
    public static readonly Problem CoverAspectRatio = new($"{Base}/offers/cover-aspect-ratio", "The cover image must be wide (16:9)", 422);
    // Deleting a file a store, offer or logo still uses.
    public static readonly Problem MediaInUse = new($"{Base}/media-in-use", "This file is still in use", 409);

    // --- City subscription (feature 050) ------------------------------------
    // The Member has no city yet. Every member route except the city step itself, the
    // catalogue and the onboarding/profiling routes answers this, and the clients
    // answer it by showing the city picker. No extension members: it must not say
    // anything an unauthenticated probe could use.
    public static readonly Problem CityRequired = new($"{Base}/city-required", "Choose your city first", 403);
    public static readonly Problem CityUnknown = new($"{Base}/city-unknown", "That city is not in the catalogue", 422);
    public static readonly Problem CityUnchanged = new($"{Base}/city-unchanged", "That is already your city", 422);
    // 409 on the ones below: the request is well formed and retrying changes nothing
    // until the state does (the dialog's facts moved, a listing is closed, the month turns).
    public static readonly Problem CityConfirmationStale = new($"{Base}/city-confirmation-stale", "The confirmation is out of date", 409);
    public static readonly Problem CityOpenRecords = new($"{Base}/city-open-records", "Close your active listings before changing city", 409);
    public static readonly Problem CityChangeNotAvailable = new($"{Base}/city-change-not-available", "You have already changed city this month", 409);
    public static readonly Problem CityAlreadyRequested = new($"{Base}/city-already-requested", "This city is already requested or authorised", 409);
    public static readonly Problem CityRequestDecided = new($"{Base}/city-request-decided", "This request has already been decided", 409);
    public static readonly Problem CityHasActiveOffers = new($"{Base}/city-has-active-offers", "Active offers still run in this city", 409);
    public static readonly Problem CityNotAssignable = new($"{Base}/city-not-assignable", "This city cannot be assigned to that account", 422);
    public static readonly Problem CityNotAuthorised = new($"{Base}/city-not-authorised", "The organisation is not authorised for that city", 422);
    // 403, not 404: the Manager can see the offer, what they lack is the city.
    public static readonly Problem CityNotAssigned = new($"{Base}/city-not-assigned", "That city is not assigned to you", 403);
    public static readonly Problem OfferCityRequired = new($"{Base}/offer-city-required", "An offer needs at least one city", 422);

    // --- Media --------------------------------------------------------------
    public static readonly Problem UnsupportedMediaType = new($"{Base}/unsupported-media-type", "Unsupported media type", 400);
    public static readonly Problem MediaDimensionsExceeded = new($"{Base}/media-dimensions-exceeded", "Media dimensions exceeded", 400);
    public static readonly Problem MediaTooLarge = new($"{Base}/media-too-large", "Media too large", 413);
    public static readonly Problem MediaQuotaExceeded = new($"{Base}/media-quota-exceeded", "Media quota exceeded", 409);
    public static readonly Problem MediaProcessingUnavailable = new($"{Base}/media-processing-unavailable", "Media processing unavailable", 503);

    // --- Server -------------------------------------------------------------
    public static readonly Problem Internal = new($"{Base}/internal", "Internal error", 500);
    public static readonly Problem RequestDeadlineExceeded = new($"{Base}/request-deadline-exceeded", "Request deadline exceeded", 503);
    public static readonly Problem ServiceUnavailable = new($"{Base}/service-unavailable", "Service unavailable", 503);

    // Keep this LAST: static fields initialise in textual order, so every
    // problem above exists by the time this reflects over them.
    /// <summary>Every problem, for exhaustiveness and uniqueness tests (the TS PROBLEM_KEYS).</summary>
    public static IReadOnlyList<Problem> All { get; } = typeof(Problems)
        .GetFields(BindingFlags.Public | BindingFlags.Static)
        .Where(f => f.FieldType == typeof(Problem))
        .Select(f => (Problem)f.GetValue(null)!)
        .ToArray();
}

public static class ProblemExtensions
{
    /// <summary>Builds the wire shape for one occurrence of a problem.</summary>
    public static ProblemResponse ToResponse(this Problem problem, string? detail = null, string? instance = null)
        => new(problem.Type, problem.Title, problem.Status, detail, instance);
}
