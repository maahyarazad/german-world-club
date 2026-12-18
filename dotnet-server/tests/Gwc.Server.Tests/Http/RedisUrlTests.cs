using System.Net.Sockets;
using Gwc.Server.Platform.Persistence;
using Xunit;

namespace Gwc.Server.Tests.Http;

public sealed class RedisUrlTests
{
    [Fact]
    public void A_unix_socket_url_becomes_a_socket_endpoint()
    {
        var o = RedisStore.ParseUrl("unix:/run/redis_example/redis.sock");
        Assert.Equal("/run/redis_example/redis.sock", Assert.IsType<UnixDomainSocketEndPoint>(Assert.Single(o.EndPoints)).ToString());
    }

    [Fact]
    public void A_tcp_connection_string_still_parses_and_a_relative_socket_path_is_refused()
    {
        Assert.Equal("localhost", Assert.IsType<System.Net.DnsEndPoint>(Assert.Single(RedisStore.ParseUrl("localhost:6379,password=x").EndPoints)).Host);
        Assert.Throws<InvalidOperationException>(() => RedisStore.ParseUrl("unix:redis.sock"));
    }
}
