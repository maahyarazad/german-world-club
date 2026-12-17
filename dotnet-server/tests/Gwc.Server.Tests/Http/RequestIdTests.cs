using Gwc.Server.Generated;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Gwc.Server.Tests.Fixtures;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Xunit;

namespace Gwc.Server.Tests.Http;

/// <summary>Feature 012, research R10: the id is the server's, always; a client's own is a separate correlation id and never a key.</summary>
public sealed class RequestIdTests
{
    [Fact]
    public void Ids_are_26_Crockford_characters_and_pass_the_shared_pattern()
    {
        var ids = new UlidFactory(TimeProvider.System);

        for (var i = 0; i < 1000; i++) Assert.True(RequestIds.IsRequestId(ids.Next()));
    }

    [Fact]
    public void Ids_minted_in_one_millisecond_sort_in_the_order_they_were_issued_and_are_unique()
    {
        var clock = new ManualClock(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));
        var ids = new UlidFactory(clock);

        var issued = Enumerable.Range(0, 5000).Select(_ => ids.Next()).ToArray();

        Assert.Equal(issued.Length, issued.Distinct().Count());
        Assert.Equal(issued, issued.Order(StringComparer.Ordinal));
    }

    [Fact]
    public void A_clock_that_steps_backwards_cannot_make_an_id_sort_before_an_issued_one()
    {
        var clock = new ManualClock(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));
        var ids = new UlidFactory(clock);
        var before = ids.Next();

        clock.Set(DateTimeOffset.FromUnixTimeMilliseconds(1_799_999_000_000));
        var after = ids.Next();

        Assert.True(string.CompareOrdinal(before, after) < 0);
    }

    [Fact]
    public void A_later_millisecond_sorts_later_and_carries_that_timestamp()
    {
        var clock = new ManualClock(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));
        var ids = new UlidFactory(clock);
        var first = ids.Next();

        clock.Advance(TimeSpan.FromMilliseconds(1));
        var second = ids.Next();

        Assert.True(string.CompareOrdinal(first, second) < 0);
        Assert.NotEqual(first[..10], second[..10]);
    }

    [Fact]
    public void Concurrent_callers_never_get_the_same_id()
    {
        var ids = new UlidFactory(TimeProvider.System);

        var all = Enumerable.Range(0, 8).AsParallel().SelectMany(_ => Enumerable.Range(0, 2000).Select(_ => ids.Next())).ToArray();

        Assert.Equal(all.Length, all.Distinct().Count());
    }

    private static KestrelFixture Server() => new KestrelFixture().WithTestEndpoints(app =>
        app.MapGet("/test/id", (HttpContext context) => Results.Text(context.TraceIdentifier)).Declare(Posture.Public(), RouteClasses.PublicPage));

    [Fact]
    public async Task The_response_echoes_the_servers_id_and_the_handler_saw_the_same_one()
    {
        await using var server = await Server().StartAsync();

        using var response = await server.Client.GetAsync("/test/id");

        var header = Assert.Single(response.Headers.GetValues("x-request-id"));
        Assert.True(RequestIds.IsRequestId(header));
        Assert.Equal(header, await response.Content.ReadAsStringAsync());
        Assert.False(response.Headers.Contains("x-client-request-id"));
    }

    [Fact]
    public async Task A_clients_id_is_echoed_on_its_own_header_and_never_becomes_the_requests_id()
    {
        await using var server = await Server().StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/test/id");
        request.Headers.TryAddWithoutValidation("x-request-id", "01ARZ3NDEKTSV4RRFFQ69G5FAV");

        using var response = await server.Client.SendAsync(request);

        Assert.Equal("01ARZ3NDEKTSV4RRFFQ69G5FAV", Assert.Single(response.Headers.GetValues("x-client-request-id")));
        Assert.NotEqual("01ARZ3NDEKTSV4RRFFQ69G5FAV", Assert.Single(response.Headers.GetValues("x-request-id")));
    }

    [Theory]
    [InlineData("short")]
    [InlineData("has space in it")]
    [InlineData("semi;colon-and-more")]
    public async Task A_malformed_client_id_is_ignored_not_echoed(string supplied)
    {
        await using var server = await Server().StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/test/id");
        request.Headers.TryAddWithoutValidation("x-request-id", supplied);

        using var response = await server.Client.SendAsync(request);

        Assert.False(response.Headers.Contains("x-client-request-id"));
        Assert.True(RequestIds.IsRequestId(Assert.Single(response.Headers.GetValues("x-request-id"))));
    }

    [Fact]
    public async Task Two_x_request_id_headers_are_not_one_id()
    {
        await using var server = await Server().StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/test/id");
        request.Headers.TryAddWithoutValidation("x-request-id", ["client-trace-0001", "client-trace-0002"]);

        using var response = await server.Client.SendAsync(request);

        Assert.False(response.Headers.Contains("x-client-request-id"));
    }

    [Fact]
    public async Task Every_request_gets_a_different_id()
    {
        await using var server = await Server().StartAsync();

        var ids = new List<string>();
        for (var i = 0; i < 20; i++)
        {
            using var response = await server.Client.GetAsync("/test/id");
            ids.Add(await response.Content.ReadAsStringAsync());
        }

        Assert.Equal(20, ids.Distinct().Count());
        Assert.Equal(ids, ids.Order(StringComparer.Ordinal));
    }
}
