using Gwc.Server.Platform.Auth;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace Gwc.Server.Tests.Auth;

public sealed class CookieTests
{
    private static string[] Written(Action<HttpResponse> act) { var c = new DefaultHttpContext(); act(c.Response); return [.. c.Response.Headers.SetCookie.Select(static x => x!)]; }

    [Fact]
    public void A_kept_secure_session_writes_the_three_cookies_in_the_order_and_text_Node_does()
    {
        Assert.Equal(
        [
            "gwc_at=tok; Max-Age=86400; Path=/; HttpOnly; Secure; SameSite=Lax",
            "gwc_rt=ref; Max-Age=2592000; Path=/auth/refresh; HttpOnly; Secure; SameSite=Strict",
            "gwc_keep=1; Max-Age=2592000; Path=/auth/refresh; HttpOnly; Secure; SameSite=Strict",
        ], Written(r => AuthCookies.Set(r, "tok", "ref", secure: true)));
    }

    [Fact]
    public void An_unticked_keep_me_signed_in_writes_browser_session_cookies_and_marks_the_session_not_kept()
    {
        Assert.Equal(
        [
            "gwc_at=tok; Path=/; HttpOnly; SameSite=Lax",
            "gwc_rt=ref; Path=/auth/refresh; HttpOnly; SameSite=Strict",
            "gwc_keep=0; Path=/auth/refresh; HttpOnly; SameSite=Strict",
        ], Written(r => AuthCookies.Set(r, "tok", "ref", secure: false, persistent: false)));
        Assert.False(AuthCookies.IsKept("0"));
        Assert.True(AuthCookies.IsKept("1"));
        Assert.True(AuthCookies.IsKept(null)); // a browser that predates the cookie is a kept one
    }

    [Fact]
    public void Without_a_refresh_token_only_the_access_cookie_is_written_and_clearing_uses_each_cookies_own_path()
    {
        Assert.Single(Written(r => AuthCookies.Set(r, "tok", null, secure: true)));
        Assert.Equal(
        [
            "gwc_at=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax",
            "gwc_rt=; Max-Age=0; Path=/auth/refresh; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax",
            "gwc_keep=; Max-Age=0; Path=/auth/refresh; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax",
        ], Written(AuthCookies.Clear));
    }

    [Fact]
    public void The_browser_cookie_lives_400_days_under_auth()
    {
        Assert.Equal(["gwc_bid=abc; Max-Age=34560000; Path=/auth; HttpOnly; Secure; SameSite=Lax"], Written(r => AuthCookies.SetBrowser(r, "abc", secure: true)));
    }

    [Fact]
    public void A_browser_id_is_reused_when_well_formed_and_minted_otherwise_and_only_its_hash_is_a_key()
    {
        var first = BrowserId.ReadOrIssue(null);
        Assert.True(first.Issued);
        Assert.Matches("^[A-Za-z0-9_-]{32}$", first.Id);
        var again = BrowserId.ReadOrIssue(first.Id);
        Assert.False(again.Issued);
        Assert.Equal(first.Key, again.Key);
        Assert.NotEqual(first.Id, first.Key);
        Assert.Equal(64, first.Key.Length);
        foreach (var bad in new[] { "short", new string('a', 65), "has space has space has", "ünïcode-ünïcode-ünïcode-x" }) Assert.True(BrowserId.ReadOrIssue(bad).Issued);
        // SHA-256("abc") is a known value, so the hash is the real one and not a stand-in.
        Assert.Equal("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", BrowserId.Hash("abc"));
    }

    [Theory]
    [InlineData("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36", "Chrome on macOS")]
    [InlineData("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1", "Safari on iOS")]
    [InlineData("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0", "Edge on Windows")]
    [InlineData("Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0", "Firefox on Linux")]
    [InlineData("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36 OPR/80", "Opera on Android")]
    [InlineData("curl/8.0", "Web browser")]
    [InlineData("", "Web browser")]
    [InlineData(null, "Web browser")]
    [InlineData("SomeBrowser (Windows)", "Windows")]
    public void A_user_agent_becomes_a_short_label_and_never_leaks_through(string? ua, string expected) => Assert.Equal(expected, DeviceLabel.ForWeb(ua));

    [Theory]
    [InlineData("iPhone 15", "iPhone 15")]
    [InlineData("  iPhone\t\n 15  ", "iPhone 15")]
    [InlineData("", "Phone")]
    [InlineData(null, "Phone")]
    [InlineData("\u0001\u0002", "Phone")]
    public void A_phones_own_name_is_cleaned_and_capped(string? name, string expected) => Assert.Equal(expected, DeviceLabel.ForPhone(name));

    [Fact]
    public void A_very_long_phone_name_is_cut_at_64()
    {
        Assert.Equal(64, DeviceLabel.ForPhone(new string('x', 200)).Length);
    }
}
