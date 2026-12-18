using DispatchR;
using DispatchR.Abstractions.Send;
using FluentValidation;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Features.Auth._Shared;
using Gwc.Server.Features.Auth.PasswordReset.ConfirmLink;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Audit;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.RateLimiting;

namespace Gwc.Server.Features.Auth.PasswordReset.ConfirmCode;

/// <summary>The code and the new password in one request, so a person cannot be left with a redeemed code and no new password. The challenge id is the limiter's key.</summary>
public sealed record ConfirmCodeBody(Guid ChallengeId, string Code, string DeviceId, string Password) : IRateLimitSubject
{
    string? IRateLimitSubject.ChallengeId => ChallengeId.ToString();
}

public sealed record ConfirmCodeCommand(Guid ChallengeId, string Code, string DeviceId, string Password, string? RequestId) : ICommand<ConfirmCodeCommand, ResetDone>;

public sealed class ConfirmCodeValidator : AbstractValidator<ConfirmCodeCommand>
{
    // The password is validated BEFORE the code is looked at, so one that is too short is a 400 that spends no guess.
    public ConfirmCodeValidator()
    {
        RuleFor(x => x.Code).NotNull().Matches("^[0-9]{" + AuthConstants.PasswordResetCodeLength + @"}\z").WithMessage("must be " + AuthConstants.PasswordResetCodeLength + " digits");
        RuleFor(x => x.DeviceId).NotNull().MinimumLength(1).MaximumLength(128);
        RuleFor(x => x.Password).NotNull().MinimumLength(8).MaximumLength(256);
    }
}

/// <summary>
/// Reset by a texted code (<c>confirm-password-reset-code.ts</c>). EVERY failure (wrong, expired, spent, exhausted, another device, unknown, member locked since) is the one <c>401 invalid-otp</c>, never <c>410</c> or
/// <c>429 attempts-exceeded</c>: a distinct answer would tell a caller whether a made-up challenge id was real (research R17). Every refusal keeps its changes, so a wrong guess still counts. The code is verified BEFORE the password is
/// hashed, so a wrong code costs the server no Argon2.
/// </summary>
public sealed class ConfirmCodeHandler(GwcDbContext db, IPasswordHasher hasher, SessionService sessions, RedisStore redis, AuditWriter audit, TimeProvider time)
    : IRequestHandler<ConfirmCodeCommand, ValueTask<Result<ResetDone>>>
{
    private static readonly string[] Purposes = ["password_reset"];
    private static readonly string[] Resettable = ["active", "inactive"];

    private static Result<ResetDone> Refusal() => Result<ResetDone>.Fail(Problems.InvalidOtp, "That code is not valid.").KeepingChanges();

    public async ValueTask<Result<ResetDone>> Handle(ConfirmCodeCommand request, CancellationToken cancellationToken)
    {
        var verified = await Otp.VerifyAsync(db, request.ChallengeId, request.Code, request.DeviceId, Purposes, time, cancellationToken);
        if (verified.Outcome != OtpOutcome.Verified || verified.AccountKind != "member") return Refusal();

        var hash = await hasher.HashAsync(request.Password, cancellationToken);
        // The password changes only for the member the CHALLENGE names, and only while they are active or inactive: one locked since the code was texted is the same refusal.
        var changed = await FinishPasswordReset.ApplyNewPasswordAsync(db, verified.AccountId!.Value, "member", hash, Resettable, cancellationToken);
        if (changed == 0) return Refusal();

        await FinishPasswordReset.EndAllSessionsAsync(db, sessions, redis, audit, verified.AccountId.Value, "member", request.RequestId, viaSms: true, cancellationToken);
        return new ResetDone();
    }
}

public static class ConfirmCodeEndpoint
{
    /// <summary>The existing <c>otp-verify</c> bucket is keyed on the challenge id, the same for a real challenge and a made-up one.</summary>
    public static RouteHandlerBuilder MapConfirmCode(this RouteGroupBuilder group) =>
        group.MapPost("/password-reset/code/confirm", Handle)
            .Declare(Posture.Public(), RouteClasses.Auth, Buckets.OtpVerify)
            .Produces<ResetResponse>(StatusCodes.Status200OK);

    private static async ValueTask<IResult> Handle(ConfirmCodeBody body, HttpContext http, IMediator mediator, CancellationToken cancellationToken)
    {
        var outcome = await mediator.Send(new ConfirmCodeCommand(body.ChallengeId, body.Code, body.DeviceId, body.Password, http.TraceIdentifier), cancellationToken);
        return outcome.IsFailure ? outcome.ToResult() : Results.Ok(new ResetResponse(true));
    }
}
