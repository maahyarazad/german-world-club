using GermanWorldClub.Api.Http;
using GermanWorldClub.Shared.Contracts;
using Microsoft.AspNetCore.Http;

namespace Gwc.Server.Platform.Cqrs;

/// <summary>The result of a command that has nothing to return. <see cref="Result{T}.ToResult()"/> answers it with 204.</summary>
public readonly record struct Unit;

/// <summary>Lets a behaviour that knows only <c>TResponse</c> build a refusal without a generic constraint (spike S2: a constrained behaviour cannot be registered).</summary>
internal interface IFailureFactory
{
    object CreateFailure(ProblemResponse problem, string? detail, ProblemOptions options);
}

/// <summary>Lets a behaviour read the outcome of a <c>Result&lt;T&gt;</c> it only knows as <c>TResponse</c>.</summary>
internal interface IResultOutcome
{
    bool IsFailure { get; }
    bool KeepsChanges { get; }
    string? ProblemType { get; }
}

/// <summary>
/// What a handler returns: a value, or a refusal. A refusal is a <see cref="ProblemResponse"/> from the closed family, a safe
/// <c>detail</c> and how to write it, and the endpoint turns either into a response with <see cref="ToResult()"/>. Exceptions are for
/// FAULTS (they become a 500 and a <c>server_faults</c> row); a business refusal is a returned failure, and it never trips a breaker.
/// <para>
/// A refusal ROLLS BACK the command's transaction, like Node's <c>throw problem</c>. A handler that must persist something and then
/// refuse (counting a wrong code, say) says so with <see cref="KeepingChanges"/>, which is a decision visible in the diff.
/// </para>
/// A <c>default</c> value is neither: it is a handler that forgot to return, and it is an error rather than a quiet success.
/// </summary>
public readonly struct Result<T> : IFailureFactory, IResultOutcome
{
    private readonly byte _state; // 0 = default (never built), 1 = value, 2 = refusal

    private Result(byte state, T? value, ProblemResponse? problem, string? detail, ProblemOptions options, bool keepsChanges)
    {
        _state = state;
        Value = value;
        Problem = problem;
        Detail = detail;
        Options = options;
        KeepsChanges = keepsChanges;
    }

    public bool IsSuccess => _state == 1;
    public bool IsFailure => _state == 2;
    public T? Value { get; }
    public ProblemResponse? Problem { get; }
    public string? Detail { get; }
    public ProblemOptions Options { get; }

    /// <summary>True when the refusal must still commit what the handler wrote.</summary>
    public bool KeepsChanges { get; }

    string? IResultOutcome.ProblemType => Problem?.Type;

    public static Result<T> Ok(T value) => new(1, value, null, null, default, false);

    /// <summary>A refusal that is a plain catalogue problem: <c>Result&lt;T&gt;.Fail(Problems.NotFound, "...")</c>. Always <c>Problems.&lt;Name&gt;</c>, never a literal.</summary>
    public static Result<T> Fail(Problem problem, string? detail = null, ProblemOptions options = default) =>
        new(2, default, new ProblemResponse(problem), detail, options, false);

    /// <summary>A refusal that carries typed data: <c>Result&lt;T&gt;.Fail(new CityOpenRecordsProblem(list), "...")</c>.</summary>
    public static Result<T> Fail(ProblemResponse problem, string? detail = null, ProblemOptions options = default)
    {
        ArgumentNullException.ThrowIfNull(problem);
        return new(2, default, problem, detail, options, false);
    }

    public static implicit operator Result<T>(T value) => Ok(value);

    /// <summary>The same refusal, but the transaction commits: for "write it down, then say no".</summary>
    public Result<T> KeepingChanges() =>
        _state == 2 ? new(2, default, Problem, Detail, Options, true) : throw new InvalidOperationException("KeepingChanges applies to a refusal.");

    /// <summary>The response for a success (<c>200</c> with the value as JSON; <c>204</c> for <see cref="Unit"/>) or the problem.</summary>
    public IResult ToResult() => ToResult(static value => value is Unit ? Results.NoContent() : Results.Ok(value));

    /// <summary>For a success that is not a plain 200: <c>result.ToResult(v =&gt; Results.Created(...))</c>.</summary>
    public IResult ToResult(Func<T, IResult> onSuccess)
    {
        ArgumentNullException.ThrowIfNull(onSuccess);
        return _state switch
        {
            1 => onSuccess(Value!),
            2 => Problem!.ToResult(Detail, Options),
            _ => throw new InvalidOperationException("A handler returned a default Result. Return Result.Ok(value) or Result.Fail(...)."),
        };
    }

    object IFailureFactory.CreateFailure(ProblemResponse problem, string? detail, ProblemOptions options) => Fail(problem, detail, options);
}
