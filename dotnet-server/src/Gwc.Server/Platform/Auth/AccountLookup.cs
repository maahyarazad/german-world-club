using Gwc.Server.Platform.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Gwc.Server.Platform.Auth;

/// <summary>An account row from whichever table held it. A bag on purpose, as in Node: the three queries select different columns and a caller guards on <see cref="Kind"/> before reading the ones that belong to it.</summary>
public sealed record FoundAccount(
    string Kind, Guid Id, string Email, string? PasswordHash, bool ResetRequired, string? Status, DateTime? EmailConfirmedAt, string? Mobile, DateTime? MobileVerifiedAt,
    string? DisplayName, bool? IsActive, string? OrganisationStatus);

/// <summary>
/// The account lookup shared by sign-in and password-reset request (<c>find-account.ts</c>): members, then admins, then organisation principals, the smallest population last.
/// <c>email</c> is unique per organisation rather than globally, so the first row wins, an active one before an inactive one.
/// </summary>
public static class AccountLookup
{
    private sealed record Row(Guid Id, string Email, string? PasswordHash, bool ResetRequired, string? Status, DateTime? EmailConfirmedAt, string? Mobile, DateTime? MobileVerifiedAt, string? DisplayName, bool? IsActive, string? OrganisationStatus, string? OrganisationKind);

    public static async Task<FoundAccount?> FindAsync(GwcDbContext db, string email, CancellationToken cancellationToken)
    {
        var member = await db.Database.SqlQuery<Row>($"""
            SELECT id AS "Id", email::text AS "Email", password_hash AS "PasswordHash", password_reset_required AS "ResetRequired", status::text AS "Status", email_confirmed_at AS "EmailConfirmedAt",
                   mobile AS "Mobile", mobile_verified_at AS "MobileVerifiedAt", display_name AS "DisplayName", NULL::boolean AS "IsActive", NULL::text AS "OrganisationStatus", NULL::text AS "OrganisationKind"
              FROM members WHERE email = {email}::citext
            """).FirstOrDefaultAsync(cancellationToken);
        if (member is not null) return To("member", member);

        var admin = await db.Database.SqlQuery<Row>($"""
            SELECT id AS "Id", email::text AS "Email", password_hash AS "PasswordHash", false AS "ResetRequired", NULL::text AS "Status", NULL::timestamptz AS "EmailConfirmedAt",
                   NULL::text AS "Mobile", NULL::timestamptz AS "MobileVerifiedAt", display_name AS "DisplayName", is_active AS "IsActive", NULL::text AS "OrganisationStatus", NULL::text AS "OrganisationKind"
              FROM admin_users WHERE email = {email}::citext
            """).FirstOrDefaultAsync(cancellationToken);
        if (admin is not null) return To("admin", admin);

        var org = await db.Database.SqlQuery<Row>($"""
            SELECT ou.id AS "Id", ou.email::text AS "Email", ou.password_hash AS "PasswordHash", false AS "ResetRequired", ou.status::text AS "Status", NULL::timestamptz AS "EmailConfirmedAt",
                   NULL::text AS "Mobile", NULL::timestamptz AS "MobileVerifiedAt", ou.display_name AS "DisplayName", NULL::boolean AS "IsActive", o.status::text AS "OrganisationStatus", o.kind::text AS "OrganisationKind"
              FROM organisation_users ou JOIN organisations o ON o.id = ou.organisation_id
             WHERE ou.email = {email}::citext
             ORDER BY (ou.status = 'active') DESC, ou.created_at ASC LIMIT 1
            """).FirstOrDefaultAsync(cancellationToken);
        return org is null ? null : To(org.OrganisationKind!, org);
    }

    private static FoundAccount To(string kind, Row r) => new(kind, r.Id, r.Email, r.PasswordHash, r.ResetRequired, r.Status, r.EmailConfirmedAt, r.Mobile, r.MobileVerifiedAt, r.DisplayName, r.IsActive, r.OrganisationStatus);
}
