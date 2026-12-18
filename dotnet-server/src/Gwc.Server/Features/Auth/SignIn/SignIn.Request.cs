using FluentValidation;
using Gwc.Server.Platform.RateLimiting;

namespace Gwc.Server.Features.Auth.SignIn;

/// <summary>The body of <c>POST /auth/sign-in</c> (<c>signInRequestSchema</c>). Its email is the stage-2 limiter's key, so it is the rate-limit subject too.</summary>
public sealed record SignInBody(string Email, string Password, string? DeviceId = null, string? DeviceLabel = null, bool? KeepSignedIn = null) : IRateLimitSubject
{
    string? IRateLimitSubject.Email => Email;
}

public sealed class SignInCommandValidator : AbstractValidator<SignInCommand>
{
    public SignInCommandValidator()
    {
        RuleFor(x => x.Email).NotNull().MaximumLength(320).Must(Gwc.Server.Platform.Auth.Emails.IsValid).WithMessage("Invalid email");
        RuleFor(x => x.Password).NotNull().MinimumLength(8).MaximumLength(256);
        RuleFor(x => x.DeviceId).MinimumLength(1).MaximumLength(128).When(x => x.DeviceId is not null);
        RuleFor(x => x.DeviceLabel).MinimumLength(1).MaximumLength(64).When(x => x.DeviceLabel is not null);
    }
}
