using Gwc.Server.Platform.Cqrs;

namespace Gwc.Server.Features.Auth.SignIn;

/// <param name="Face">"mobile" when a device id came with the request, otherwise "web".</param>
/// <param name="BrowserKey">The browser's id, already hashed; web only.</param>
public sealed record SignInCommand(
    string Email, string Password, string? DeviceId, string? DeviceLabel, string Face, string? BrowserKey, string? Ip, string? UserAgent, string? RequestId)
    : ICommand<SignInCommand, SignInOutcome>;

/// <summary>What happened. The endpoint shapes it into cookies or a body; none of the rules are down there.</summary>
public sealed record SignInOutcome(
    string Outcome, string? Token = null, int? ExpiresIn = null, string? RefreshToken = null, SignedInPrincipal? Principal = null, Guid? ChallengeId = null, string? SentTo = null);

public sealed record SignedInPrincipal(Guid Id, string Kind, string? DisplayName);
