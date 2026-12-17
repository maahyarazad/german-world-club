using System.Net;
using System.Net.Http.Json;
using Gwc.Server.Platform.Http.Json;
using Gwc.Server.Tests.Repo;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Xunit;

namespace Gwc.Server.Tests.Rdg;

/// <summary>
/// SPIKE S1 (T029): which endpoint shapes the Request Delegate Generator compiles, and the check that keeps real endpoints on that path.
/// The generator's own diagnostics are build errors (<c>Directory.Build.props</c>), but a shape it does not recognise at all raises no
/// diagnostic and is silently served by the reflection path, so coverage is asserted here from its output.
/// </summary>
public sealed class RdgCoverageTests
{
    private static string SpikeFile => Path.Combine(RepoPaths.DotnetServer, "tests", "Gwc.Server.Tests", "Rdg", "SpikeEndpoints.cs");

    [Fact]
    public void Every_Map_call_in_the_spike_endpoints_has_an_interception_in_the_generated_file()
    {
        var intercepted = RdgSites.Intercepted(RdgSites.GeneratedFileOf(Path.Combine("tests", "Gwc.Server.Tests")));
        var calls = RdgSites.CallSites("SpikeEndpoints.cs", File.ReadAllText(SpikeFile));

        // 11 literal Map calls: group MapGet, MapGet and MapPost with a method group, MapMethods x2, Map, MapGet returning ValueTask, Delete, Put, Patch, and the MapPost inside the extension method.
        Assert.Equal(11, calls.Count);
        Assert.Empty(RdgSites.NotIntercepted(SpikeFile, intercepted));
    }

    [Fact]
    public void Every_Map_call_in_the_real_server_is_compiled_by_the_generator()
    {
        var root = Path.Combine(RepoPaths.DotnetServer, "src", "Gwc.Server");
        // The generated EF model and the build output are not hand-written endpoints.
        var files = Directory.EnumerateFiles(root, "*.cs", SearchOption.AllDirectories)
            .Where(f => !f.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}") && !f.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}")
                        && !f.Contains($"{Path.DirectorySeparatorChar}Generated{Path.DirectorySeparatorChar}"))
            .ToList();
        var withCalls = files.Where(f => RdgSites.CallSites(Path.GetFileName(f), File.ReadAllText(f)).Count > 0).ToList();
        if (withCalls.Count == 0) return; // no endpoint yet: nothing to compile, and the first one makes this test real

        var intercepted = RdgSites.Intercepted(RdgSites.GeneratedFileOf(Path.Combine("src", "Gwc.Server")));
        Assert.Empty(withCalls.SelectMany(f => RdgSites.NotIntercepted(f, intercepted)));
    }

    [Fact]
    public void The_checker_reports_a_call_that_the_generator_did_not_compile()
    {
        // Counter-assertion: a file with a call at an offset the generator never saw is reported with its line, so a green test above is not a checker that reports nothing.
        var temp = Path.Combine(Path.GetTempPath(), "SpikeEndpoints.cs");
        File.WriteAllText(temp, "// not compiled\nvar x = app.MapGet(\"/ghost\", () => 1);\n");
        try
        {
            var missing = RdgSites.NotIntercepted(temp, RdgSites.Intercepted(RdgSites.GeneratedFileOf(Path.Combine("tests", "Gwc.Server.Tests"))));

            Assert.Equal(["SpikeEndpoints.cs:2"], missing);
        }
        finally { File.Delete(temp); }
    }

    [Fact]
    public void A_RequestDelegate_handler_raises_no_diagnostic_and_is_not_compiled_so_the_checker_is_the_only_thing_that_sees_it()
    {
        var file = Path.Combine(RepoPaths.DotnetServer, "tests", "Gwc.Server.Tests", "Rdg", "SpikeUnsupported.cs");

        var missing = RdgSites.NotIntercepted(file, RdgSites.Intercepted(RdgSites.GeneratedFileOf(Path.Combine("tests", "Gwc.Server.Tests"))));

        // The build passed (RDG002 etc. are errors), yet the call is not intercepted: it is served by the run-time path.
        Assert.Equal(["SpikeUnsupported.cs:13"], missing);
    }

    private static async Task<(WebApplication App, HttpClient Client)> StartAsync(bool gwcJson = false)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Services.AddSingleton<ISpikeService, SpikeService>();
        if (gwcJson) builder.Services.AddGwcJson();
        var app = builder.Build();
        SpikeEndpoints.Map(app);
        await app.StartAsync();
        return (app, new HttpClient(new SocketsHttpHandler { AllowAutoRedirect = false }) { BaseAddress = new Uri(app.Urls.First()) });
    }

    [Fact]
    public async Task The_generated_delegates_bind_and_answer_for_every_shape()
    {
        var (app, client) = await StartAsync();
        try
        {
            Assert.Equal("group-get", await client.GetStringAsync("/spike/group-get"));
            Assert.Equal("hello", await client.GetStringAsync("/spike/method-group"));
            Assert.Equal("vt", (await client.GetFromJsonAsync<string>("/spike/value-task")));
            Assert.Equal("any", await (await client.PostAsync("/spike/any-method", null)).Content.ReadAsStringAsync());

            using var slice = await client.PostAsJsonAsync("/spike/slice-post", new SpikeBody("ada"));
            Assert.Equal("ada", await slice.Content.ReadAsStringAsync());
            using var body = await client.PostAsJsonAsync("/spike/body", new SpikeBody("ada"));
            Assert.Equal("adahello", await body.Content.ReadAsStringAsync());
            using var put = await client.PutAsJsonAsync("/spike/put", new SpikeBody("p"));
            Assert.Equal("p", await put.Content.ReadAsStringAsync());
            using var patch = await client.PatchAsJsonAsync("/spike/patch", new SpikeBody("q"));
            Assert.Equal("q", await patch.Content.ReadAsStringAsync());
            using var delete = await client.DeleteAsync("/spike/delete");
            Assert.Equal(HttpStatusCode.NoContent, delete.StatusCode);
        }
        finally { client.Dispose(); await app.StopAsync(); await app.DisposeAsync(); }
    }

    [Fact]
    public async Task HEAD_is_answered_only_where_a_route_says_so_which_Fastify_does_for_every_GET()
    {
        var (app, client) = await StartAsync();
        try
        {
            async Task<HttpStatusCode> Head(string path) { using var r = await client.SendAsync(new HttpRequestMessage(HttpMethod.Head, path)); return r.StatusCode; }

            // A route mapped with MapGet alone does NOT answer HEAD (Fastify's exposeHeadRoutes does). A route that maps HEAD does.
            Assert.Equal(HttpStatusCode.MethodNotAllowed, await Head("/spike/group-get"));
            Assert.Equal(HttpStatusCode.OK, await Head("/spike/map-methods-head"));
            Assert.Equal(HttpStatusCode.OK, await Head("/spike/map-methods-two"));
            // Counter-assertion: the same route answers GET.
            using var get = await client.GetAsync("/spike/map-methods-two");
            Assert.Equal(HttpStatusCode.OK, get.StatusCode);
        }
        finally { client.Dispose(); await app.StopAsync(); await app.DisposeAsync(); }
    }

    [Fact]
    public async Task With_the_production_JSON_resolver_a_request_body_type_that_is_not_registered_fails_at_the_first_request()
    {
        var (app, client) = await StartAsync(gwcJson: true);
        try
        {
            using var response = await client.PostAsJsonAsync("/spike/slice-post", new SpikeBody("ada"));

            // SpikeBody is not in GwcJsonContext, and the resolver is REPLACED, so binding it throws: a request DTO is part of the allow-list too.
            Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        }
        finally { client.Dispose(); await app.StopAsync(); await app.DisposeAsync(); }
    }
}
