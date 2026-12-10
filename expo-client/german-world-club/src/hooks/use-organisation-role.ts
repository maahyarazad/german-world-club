import { useEffect, useState } from 'react';

import { ApiError } from '@/api/client';
import { profileApi } from '@/api/endpoints';

export type OrganisationRole = 'owner' | 'manager' | 'staff';

/**
 * The signed-in organisation account's role, read from the profile the server resolves per request
 * (feature 050). Only for what a screen SHOWS (a request button for the Owner, "ask your owner" for
 * anyone else): the server refuses a Manager's request whatever this says. `null` until the answer
 * arrives, and after a failure, which is logged.
 */
export function useOrganisationRole(kind: 'merchant' | 'partner' = 'merchant') {
  const [role, setRole] = useState<OrganisationRole | null>(null);
  useEffect(() => {
    let current = true;
    profileApi.organisation(kind).then(
      (profile) => { if (current) setRole(profile.role as OrganisationRole); },
      (error: unknown) => console.error('useOrganisationRole.load', error instanceof ApiError ? error.problem : error),
    );
    return () => { current = false; };
  }, [kind]);
  return role;
}
