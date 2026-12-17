import {
  ACCESS_TOKEN_TTL_SECONDS,
  COOKIES,
  OTP_RESEND_COOLDOWN_SECONDS,
  OTP_TTL_SECONDS,
  PASSWORD_RESET_CODE_LENGTH,
  PASSWORD_RESET_TTL_SECONDS,
  REFRESH_TTL_DAYS,
} from '../../../packages/contracts/src/auth.ts'
import {
  ACCEPTED_MEDIA_TYPES,
  BREAKPOINT_WIDTHS,
  MERCHANT_IMAGE_MAX_BYTES,
  MERCHANT_VIDEO_MAX_BYTES,
} from '../../../packages/contracts/src/media.ts'
import { CLIENT_REQUEST_ID, REQUEST_ID } from '../../../packages/contracts/src/request-id.ts'
import { SEARCH_MAX_LENGTH, SEARCH_MAX_TERMS, SEARCH_MIN_LENGTH } from '../../../packages/contracts/src/search.ts'
import { csHeader, csString, pascal, textFile } from './emit.ts'
import type { Generator } from './types.ts'

function int(name: string, value: unknown): string {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new Error(`${name} is not an integer: ${String(value)}`)
  return String(value)
}

/**
 * A JavaScript pattern as a .NET one. Only the shape the contract uses is accepted (`^...$`), and the closing `$`
 * becomes `\z`: in JavaScript `$` means the very end of the string, in .NET it also matches before a trailing
 * newline, so `"ABC\n"` would pass a .NET `^...$` that JavaScript rejects. Anything else fails loudly here
 * rather than being translated on a guess.
 */
function dotnetPattern(re: RegExp): string {
  if (re.flags !== '') throw new Error(`pattern ${re} has flags (${re.flags}); this generator does not translate them`)
  const src = re.source
  if (!src.startsWith('^') || !src.endsWith('$')) throw new Error(`pattern ${re} is not of the form ^...$`)
  if (/\\[^\\\-\[\]{}()*+?.^$|/dDwWsSbB]/.test(src) || src.includes('(?')) throw new Error(`pattern ${re} uses syntax this generator has not been taught`)
  return src.slice(0, -1) + '\\z'
}

export const constants: Generator = {
  name: 'constants',
  generate: () => {
    const cookieLines = Object.entries(COOKIES).map(([k, v]) => `    public const string ${pascal(k)} = ${csString(v)};`)
    const mediaTypeLines = Object.entries(ACCEPTED_MEDIA_TYPES).map(([k, v]) => `        [${csString(k)}] = ${csString(v)},`)
    const breakpointLines = Object.entries(BREAKPOINT_WIDTHS).map(([k, v]) => `        [${csString(k)}] = ${int(k, v)},`)

    const body = [
      csHeader('packages/contracts/src/auth.ts, media.ts, request-id.ts and search.ts'),
      'using System.Collections.Frozen;',
      'using System.Text.RegularExpressions;',
      '',
      'namespace Gwc.Server.Generated;',
      '',
      '/// <summary>Lifetimes and lengths of the sign-in artefacts (auth.ts, password-reset code length).</summary>',
      'public static class AuthConstants',
      '{',
      `    public const int AccessTokenTtlSeconds = ${int('ACCESS_TOKEN_TTL_SECONDS', ACCESS_TOKEN_TTL_SECONDS)};`,
      `    public const int RefreshTtlDaysWeb = ${int('REFRESH_TTL_DAYS.web', REFRESH_TTL_DAYS.web)};`,
      `    public const int RefreshTtlDaysMobile = ${int('REFRESH_TTL_DAYS.mobile', REFRESH_TTL_DAYS.mobile)};`,
      `    public const int OtpTtlSeconds = ${int('OTP_TTL_SECONDS', OTP_TTL_SECONDS)};`,
      `    public const int OtpResendCooldownSeconds = ${int('OTP_RESEND_COOLDOWN_SECONDS', OTP_RESEND_COOLDOWN_SECONDS)};`,
      `    public const int PasswordResetTtlSeconds = ${int('PASSWORD_RESET_TTL_SECONDS', PASSWORD_RESET_TTL_SECONDS)};`,
      `    public const int PasswordResetCodeLength = ${int('PASSWORD_RESET_CODE_LENGTH', PASSWORD_RESET_CODE_LENGTH)};`,
      '}',
      '',
      '/// <summary>Cookie names, shared so a client and the server cannot disagree (COOKIES).</summary>',
      'public static class Cookies',
      '{',
      ...cookieLines,
      '}',
      '',
      '/// <summary>What the media pipeline accepts and how big it makes things (media.ts).</summary>',
      'public static class MediaConstants',
      '{',
      '    /// <summary>MIME type to kind (`image` or `video`). HEIC is deliberately absent: the server cannot decode it.</summary>',
      '    public static readonly FrozenDictionary<string, string> AcceptedMediaTypes = new Dictionary<string, string>',
      '    {',
      ...mediaTypeLines,
      '    }.ToFrozenDictionary();',
      '',
      '    /// <summary>Width caps per image variant.</summary>',
      '    public static readonly FrozenDictionary<string, int> BreakpointWidths = new Dictionary<string, int>',
      '    {',
      ...breakpointLines,
      '    }.ToFrozenDictionary();',
      '',
      `    public const long MerchantImageMaxBytes = ${int('MERCHANT_IMAGE_MAX_BYTES', MERCHANT_IMAGE_MAX_BYTES)};`,
      `    public const long MerchantVideoMaxBytes = ${int('MERCHANT_VIDEO_MAX_BYTES', MERCHANT_VIDEO_MAX_BYTES)};`,
      '}',
      '',
      '/// <summary>The bounds of a typed search (search.ts). The route validates them; the term splitter keeps a caller that skipped it bounded.</summary>',
      'public static class SearchConstants',
      '{',
      `    public const int MinLength = ${int('SEARCH_MIN_LENGTH', SEARCH_MIN_LENGTH)};`,
      `    public const int MaxLength = ${int('SEARCH_MAX_LENGTH', SEARCH_MAX_LENGTH)};`,
      `    public const int MaxTerms = ${int('SEARCH_MAX_TERMS', SEARCH_MAX_TERMS)};`,
      '}',
      '',
      '/// <summary>The two request-id shapes (request-id.ts). The server\'s own id is never taken from a client.</summary>',
      'public static partial class RequestIds',
      '{',
      `    public const string RequestIdPattern = ${csString(dotnetPattern(REQUEST_ID))};`,
      `    public const string ClientRequestIdPattern = ${csString(dotnetPattern(CLIENT_REQUEST_ID))};`,
      '',
      '    [GeneratedRegex(RequestIdPattern, RegexOptions.CultureInvariant)]',
      '    private static partial Regex RequestIdRegex();',
      '',
      '    [GeneratedRegex(ClientRequestIdPattern, RegexOptions.CultureInvariant)]',
      '    private static partial Regex ClientRequestIdRegex();',
      '',
      '    public static bool IsRequestId(string? value) => value is not null && RequestIdRegex().IsMatch(value);',
      '',
      '    public static bool IsClientRequestId(string? value) => value is not null && ClientRequestIdRegex().IsMatch(value);',
      '}',
    ].join('\n')
    return [textFile('src/Gwc.Server/Generated/Constants.g.cs', body)]
  },
}
