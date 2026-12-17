import {
  AUDIENCES,
  FLAGS,
  MEMBER_PERMISSIONS,
  MEMBER_STATUSES,
  MODULES,
  TOKEN_AUDIENCES,
} from '../../../packages/contracts/src/permissions.ts'
import { CONSOLE_KINDS, HOME_FOR_KIND } from '../../../packages/contracts/src/capabilities.ts'
import { csHeader, csString, enumWithWire, pascal, textFile } from './emit.ts'
import type { Generator } from './types.ts'

// `Module` and `Flag` are called PermissionModule and PermissionFlag here: an enum named Module collides with
// System.Reflection.Module in any file that imports both namespaces. The wire strings are exactly the contract's.
export const permissions: Generator = {
  name: 'permissions',
  generate: () => {
    const body = [
      csHeader('packages/contracts/src/permissions.ts and capabilities.ts'),
      'namespace Gwc.Server.Generated;',
      '',
      enumWithWire({ name: 'Audience', values: AUDIENCES, doc: 'Who a route is for (AUDIENCES).' }),
      '',
      enumWithWire({ name: 'TokenAudience', values: TOKEN_AUDIENCES, doc: 'The `aud` claim of an access token (TOKEN_AUDIENCES). Staff tokens say `admin`.' }),
      '',
      enumWithWire({ name: 'PermissionFlag', values: FLAGS, doc: 'The five flags of a module grant (FLAGS).' }),
      '',
      enumWithWire({ name: 'PermissionModule', values: MODULES, doc: 'Administrative modules a staff grant can name (MODULES).' }),
      '',
      enumWithWire({ name: 'MemberPermission', values: MEMBER_PERMISSIONS, doc: 'Per-member permission flags; members have no module matrix (MEMBER_PERMISSIONS).' }),
      '',
      enumWithWire({ name: 'MemberStatus', values: MEMBER_STATUSES, doc: 'Member account states. Only `active` may sign in (MEMBER_STATUSES).' }),
      '',
      enumWithWire({ name: 'ConsoleKind', values: CONSOLE_KINDS, doc: 'Principal kinds the console routes on (CONSOLE_KINDS).' }),
      '',
      '/// <summary>Where each principal kind lands after sign-in (HOME_FOR_KIND). The server never tells a client which URL to visit; it answers with the kind.</summary>',
      'public static class HomeForKind',
      '{',
      ...CONSOLE_KINDS.map((k) => `    public const string ${pascal(k)} = ${csString(HOME_FOR_KIND[k])};`),
      '}',
    ].join('\n')
    return [textFile('src/Gwc.Server/Generated/Permissions.g.cs', body)]
  },
}
