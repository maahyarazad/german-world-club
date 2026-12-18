using DispatchR;
using DispatchR.Abstractions.Send;
using FluentValidation;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Integrations;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Features.Auth.PasswordReset.RequestLink;

public sealed record RequestLinkBody(string Email) : IRateLimitSubject
{
    string? IRateLimitSubject.Email => Email;
}

public sealed record RequestLinkCommand(string Email) : ICommand<RequestLinkCommand, Requested>;

public sealed record Requested(bool RequestedFlag = true);

/// <summary><c>passwordResetAcceptedSchema</c>: <c>{ requested: true }</c> for every address, known or not.</summary>
public sealed record RequestLinkResponse(bool Requested);

public sealed class RequestLinkValidator : AbstractValidator<RequestLinkCommand>
{
    public RequestLinkValidator() => RuleFor(x => x.Email).NotNull().MaximumLength(320).Must(Emails.IsValid).WithMessage("Invalid email");
}

/// <summary>
/// Mints a single-use reset token and mails the link (<c>request-password-reset.ts</c>). The answer is the same whether the address has an account or not (non-enumeration): the work that differs, a row and a queued mail,
/// is not on the response path. The mail is queued in the same transaction as the token, so a token without a mail, or a mail for a token that rolled back, cannot exist.
/// </summary>
public sealed class RequestLinkHandler(GwcDbContext db, MailService mail) : IRequestHandler<RequestLinkCommand, ValueTask<Result<Requested>>>
{
    public async ValueTask<Result<Requested>> Handle(RequestLinkCommand request, CancellationToken cancellationToken)
    {
        var account = await AccountLookup.FindAsync(db, request.Email, cancellationToken);
        if (account is not null)
        {
            var token = SessionService.NewOpaqueToken();
            var hash = SessionService.HashRefresh(token);
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO password_reset_tokens (account_id, account_kind, token_hash, expires_at)
                VALUES ({account.Id}, {account.Kind}::account_kind, {hash}, now() + make_interval(secs => {AuthConstants.PasswordResetTtlSeconds}))
                """, cancellationToken);
            await mail.SendResetMailAsync(account.Email, token, db, cancellationToken);
        }
        return new Requested();
    }
}

public static class RequestLinkEndpoint
{
    public static RouteHandlerBuilder MapRequestLink(this RouteGroupBuilder group) =>
        group.MapPost("/password-reset/request", Handle)
            .Declare(Posture.Public(), RouteClasses.Auth, Buckets.PasswordReset)
            .Produces<RequestLinkResponse>(StatusCodes.Status202Accepted);

    private static async ValueTask<IResult> Handle(RequestLinkBody body, IMediator mediator, CancellationToken cancellationToken)
    {
        var outcome = await mediator.Send(new RequestLinkCommand(body.Email), cancellationToken);
        return outcome.IsFailure ? outcome.ToResult() : Results.Json(new RequestLinkResponse(true), statusCode: StatusCodes.Status202Accepted);
    }
}
