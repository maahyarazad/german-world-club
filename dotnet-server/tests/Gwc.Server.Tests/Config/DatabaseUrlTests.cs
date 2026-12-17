using Gwc.Server.Platform.Config;
using Npgsql;
using Xunit;

namespace Gwc.Server.Tests.Config;

public sealed class DatabaseUrlTests
{
    [Theory]
    [InlineData(1000, 900)]   // the tightest deadline today
    [InlineData(5000, 4900)]
    [InlineData(300, 250)]    // never below the floor
    [InlineData(100, 250)]
    public void The_statement_timeout_sits_just_inside_the_tightest_deadline(int deadline, int expected) =>
        Assert.Equal(expected, DatabaseUrl.StatementTimeoutMs(deadline));

    [Fact]
    public void Converts_every_part_and_adds_the_pool_settings_Node_has()
    {
        var b = DatabaseUrl.Convert("postgres://gwc:s3cr%40t%2Fx@db.internal:6543/club?sslmode=require", 1000);
        Assert.Equal("db.internal", b.Host);
        Assert.Equal(6543, b.Port);
        Assert.Equal("club", b.Database);
        Assert.Equal("gwc", b.Username);
        Assert.Equal("s3cr@t/x", b.Password);            // percent-decoding: a password with @ or / is the normal case
        Assert.Equal(SslMode.Require, b.SslMode);
        Assert.Equal("gwc-dotnet", b.ApplicationName);
        Assert.Equal(10, b.MaxPoolSize);
        Assert.Equal(5, b.Timeout);
        Assert.Equal(30, b.ConnectionIdleLifetime);
        Assert.Equal("-c statement_timeout=900", b.Options);
    }

    [Fact]
    public void The_pool_is_smaller_under_test_and_the_scheme_may_be_postgresql()
    {
        var b = DatabaseUrl.Convert("postgresql://u@127.0.0.1/gwc_scratch_x", 1000, isTest: true);
        Assert.Equal(4, b.MaxPoolSize);
        Assert.Equal(5432, b.Port);
        Assert.Null(b.Password);
    }

    [Fact]
    public void A_unix_socket_names_its_directory_in_the_host_parameter()
    {
        var b = DatabaseUrl.Convert("postgres://gwc@/club?host=/var/run/postgresql", 1000);
        Assert.Equal("/var/run/postgresql", b.Host);
    }

    [Fact]
    public void A_stray_percent_sign_in_a_password_is_kept_literally()
    {
        Assert.Equal("p%ss", DatabaseUrl.Convert("postgres://u:p%ss@h/db", 1000).Password);
        Assert.Equal("p s", DatabaseUrl.Convert("postgres://u:p%20s@h/db", 1000).Password);
    }

    [Fact]
    public void A_password_may_contain_an_at_sign_and_an_IPv6_host_is_read()
    {
        var b = DatabaseUrl.Convert("postgres://u:p@ss:w0rd@[::1]:5433/db", 1000);
        Assert.Equal("p@ss:w0rd", b.Password);          // the LAST @ ends the user information
        Assert.Equal("::1", b.Host);
        Assert.Equal(5433, b.Port);
    }

    [Theory]
    [InlineData("postgres://u:PASSWORD-1@h:0/db")]
    [InlineData("postgres://u:PASSWORD-1@h:70000/db")]
    [InlineData("postgres://u:PASSWORD-1@h:abc/db")]
    [InlineData("postgres://u:PASSWORD-1@h/a/b")]
    [InlineData("mysql://u:PASSWORD-1@h/db")]
    [InlineData("not a url PASSWORD-1")]
    [InlineData("postgres://u:PASSWORD-1@h/")]
    [InlineData("postgres://u:PASSWORD-1@h/db?schema=other")]
    [InlineData("postgres://u:PASSWORD-1@h/db?sslmode=maybe")]
    [InlineData("postgres://u:PASSWORD-1@/db")]
    public void A_bad_url_is_refused_without_echoing_the_password(string url)
    {
        var e = Assert.Throws<ConfigurationRefusedException>(() => DatabaseUrl.Convert(url, 1000));
        Assert.Equal("DATABASE_URL", Assert.Single(e.Problems).Variable);
        Assert.DoesNotContain("PASSWORD-1", e.Message);
    }

    [Fact]
    public void An_unknown_parameter_is_named_so_the_operator_can_see_what_was_ignored_elsewhere()
    {
        var e = Assert.Throws<ConfigurationRefusedException>(() => DatabaseUrl.Convert("postgres://u@h/db?schema=other", 1000));
        Assert.Contains("schema", e.Message);
    }
}
