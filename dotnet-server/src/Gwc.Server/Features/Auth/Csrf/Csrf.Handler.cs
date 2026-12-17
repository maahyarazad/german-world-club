using DispatchR.Abstractions.Send;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Http;

namespace Gwc.Server.Features.Auth.Csrf;

/// <summary>Port of <c>reply.generateCsrf()</c>: reuse the browser's secret when it has one, otherwise mint one; either way mint a fresh token (a new salt) over it.</summary>
public sealed class CsrfHandler : IRequestHandler<CsrfQuery, ValueTask<Result<CsrfOutcome>>>
{
    public ValueTask<Result<CsrfOutcome>> Handle(CsrfQuery request, CancellationToken cancellationToken)
    {
        var secret = string.IsNullOrEmpty(request.ExistingSecret) ? CsrfTokens.NewSecret() : request.ExistingSecret;
        var minted = string.IsNullOrEmpty(request.ExistingSecret) ? secret : null;
        return ValueTask.FromResult(Result<CsrfOutcome>.Ok(new CsrfOutcome(CsrfTokens.Create(secret), minted)));
    }
}
