using DispatchR.Abstractions.Send;
using FluentValidation;
using FluentValidation.Results;
using GermanWorldClub.Shared.Contracts;

namespace Gwc.Server.Platform.Cqrs.Behaviors;

/// <summary>
/// Runs the FluentValidation validators registered for the request, and answers the first failing set as <c>validation-failed</c>
/// without running the handler (and so without opening a transaction). A request with no validator is passed on unchanged. The
/// response type is built through <see cref="IFailureFactory"/> and not a constraint: spike S2 showed a constrained behaviour cannot be registered.
/// </summary>
public sealed class ValidationBehavior<TRequest, TResponse>(IEnumerable<IValidator<TRequest>> validators)
    : IPipelineBehavior<TRequest, ValueTask<TResponse>>
    where TRequest : class, IRequest<TRequest, ValueTask<TResponse>>
{
    public required IRequestHandler<TRequest, ValueTask<TResponse>> NextPipeline { get; set; }

    public async ValueTask<TResponse> Handle(TRequest request, CancellationToken cancellationToken)
    {
        var rules = validators as IValidator<TRequest>[] ?? [.. validators];
        if (rules.Length == 0) return await NextPipeline.Handle(request, cancellationToken);

        var context = new ValidationContext<TRequest>(request);
        var failures = new List<ValidationFailure>();
        foreach (var rule in rules) failures.AddRange((await rule.ValidateAsync(context, cancellationToken)).Errors);
        if (failures.Count == 0) return await NextPipeline.Handle(request, cancellationToken);

        if (default(TResponse) is not IFailureFactory factory)
            throw new InvalidOperationException($"{typeof(TRequest).Name} has validators but returns {typeof(TResponse).Name}, which cannot carry a refusal. Return Result<T>.");

        var errors = failures.Select(f => new FieldError(ValidationPath.From(f.PropertyName), f.ErrorMessage)).ToList();
        // A number that is not a mobile that exists is its own refusal (feature 031), so a client can show it on the number field rather than as a generic "invalid request".
        var problem = errors.Any(static e => e.Path == "mobile") ? ValidationProblemResponse.InvalidMobile(errors) : ValidationProblemResponse.Failed(errors);
        return (TResponse)factory.CreateFailure(problem, null, default);
    }
}

/// <summary>
/// FluentValidation names a failing member <c>Confirm.FromCityId</c> or <c>Items[0].Name</c>; the wire (Zod's issue path, which every
/// client already reads) is <c>confirm/fromCityId</c> and <c>items/0/name</c>.
/// </summary>
public static class ValidationPath
{
    public static string From(string? propertyName)
    {
        if (string.IsNullOrEmpty(propertyName)) return "";
        var parts = new List<string>();
        foreach (var segment in propertyName.Split('.', StringSplitOptions.RemoveEmptyEntries))
        {
            // "Items[0]" is the member "Items" and then the index 0.
            var bracket = segment.IndexOf('[', StringComparison.Ordinal);
            var name = bracket < 0 ? segment : segment[..bracket];
            if (name.Length > 0) parts.Add(char.ToLowerInvariant(name[0]) + name[1..]);
            var rest = bracket < 0 ? "" : segment[bracket..];
            while (rest.StartsWith('['))
            {
                var close = rest.IndexOf(']', StringComparison.Ordinal);
                if (close < 0) break;
                parts.Add(rest[1..close]);
                rest = rest[(close + 1)..];
            }
        }
        return string.Join('/', parts);
    }
}
