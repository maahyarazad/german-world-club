using System.Reflection;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using GermanWorldClub.Api.Http;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Platform.Http.Json;
using Gwc.Server.Tests.Repo;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace Gwc.Server.Tests.Errors;

/// <summary>
/// The closed family (<c>contracts/problem-responses.md</c> §1): every error body is a <see cref="ProblemResponse"/> or a sealed
/// subtype declared in one file and registered in <see cref="GwcJsonContext"/>, and the resolver is REPLACED, so an unregistered
/// type is an error and not a silent reflection write.
/// </summary>
public sealed class ProblemResponseCoverageTests
{
    private static readonly string[] Standard = ["type", "title", "status", "detail", "instance", "requestId"];

    private static List<Type> Subtypes() => typeof(ProblemResponse).Assembly.GetTypes().Where(t => t != typeof(ProblemResponse) && typeof(ProblemResponse).IsAssignableFrom(t)).ToList();

    private static string ServerSource() => Path.Combine(RepoPaths.DotnetServer, "src", "Gwc.Server");

    [Fact]
    public void There_are_thirteen_subtypes_and_each_is_sealed_and_registered()
    {
        var subtypes = Subtypes();
        Assert.Equal(13, subtypes.Count);
        Assert.All(subtypes, t => Assert.True(t.IsSealed, $"{t.Name} must be sealed"));
        Assert.All(subtypes, t => Assert.NotNull(GwcJsonContext.Default.GetTypeInfo(t)));
        Assert.NotNull(GwcJsonContext.Default.GetTypeInfo(typeof(ProblemResponse)));
    }

    [Fact]
    public void Every_subtype_is_declared_in_ProblemResponses_cs_and_nowhere_else()
    {
        var allowed = Path.Combine("Platform", "Errors", "ProblemResponses.cs");
        var files = Directory.EnumerateFiles(ServerSource(), "*.cs", SearchOption.AllDirectories).Where(f => !f.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}") && !f.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}")).ToList();
        var declarers = files.Where(f => System.Text.RegularExpressions.Regex.IsMatch(File.ReadAllText(f), @":\s*ProblemResponse\b")).ToList();

        Assert.Single(declarers);
        Assert.EndsWith(allowed, declarers[0], StringComparison.Ordinal);
    }

    [Fact]
    public void No_subtype_declares_a_member_whose_wire_name_is_a_standard_one()
    {
        foreach (var t in Subtypes())
            foreach (var p in t.GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
            {
                var wire = p.GetCustomAttribute<JsonPropertyNameAttribute>()?.Name ?? JsonNamingPolicy.CamelCase.ConvertName(p.Name);
                Assert.DoesNotContain(wire, Standard);
            }
    }

    private sealed record Unregistered() : ProblemResponse(Problems.NotFound);

    /// <summary>Runs the real writer and hands back what it threw, instead of letting Kestrel turn it into an empty 500.</summary>
    private sealed class Capture(IResult inner) : IResult
    {
        public Exception? Thrown { get; private set; }

        public async Task ExecuteAsync(HttpContext httpContext)
        {
            try { await inner.ExecuteAsync(httpContext); }
            catch (Exception e) { Thrown = e; httpContext.Response.StatusCode = 599; }
        }
    }

    [Fact]
    public async Task A_subtype_that_is_not_registered_cannot_be_written()
    {
        var capture = new Capture(new Unregistered().ToResult("x"));
        await using var host = await ProblemHost.StartAsync(_ => capture);

        using var response = await host.Client.GetAsync("/x");

        Assert.IsType<NotSupportedException>(capture.Thrown);
        Assert.Equal(599, (int)response.StatusCode);
    }

    [Fact]
    public async Task The_chained_wiring_would_have_written_it_so_this_test_notices_if_the_wiring_changes()
    {
        // Counter-assertion for the test above: Insert-into-the-chain compiles, runs, and serialises the unregistered type through
        // reflection. Only REPLACING the resolver makes it an error (problem-responses.md §5, rule 4).
        var capture = new Capture(new Unregistered().ToResult("x"));
        await using var host = await ProblemHost.StartAsync(_ => capture, configureJson: services =>
            services.ConfigureHttpJsonOptions(o =>
            {
                o.SerializerOptions.TypeInfoResolver = new DefaultJsonTypeInfoResolver();
                o.SerializerOptions.TypeInfoResolverChain.Insert(0, GwcJsonContext.Default);
            }));

        using var response = await host.Client.GetAsync("/x");

        Assert.Null(capture.Thrown);
        Assert.Equal(404, (int)response.StatusCode);
        Assert.Contains("\"type\"", await response.Content.ReadAsStringAsync());
    }

    [Fact]
    public void The_production_options_hold_the_context_alone()
    {
        var options = GwcJson.Configure(new JsonSerializerOptions());

        Assert.Single(options.TypeInfoResolverChain);
        Assert.Same(GwcJsonContext.Default, options.TypeInfoResolverChain[0]);
        Assert.Throws<NotSupportedException>(() => JsonSerializer.Serialize(new Unregistered(), typeof(Unregistered), options));
    }
}
