import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../../services/auth';

/** After an expired session: what to reopen (and restore) once the same user has logged in again. */
export interface AssignmentReturn { userId: number; url: string; at: number; draft: unknown; }

const KEY = 'vativa_assignment_return';

export function readReturn(): AssignmentReturn | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as AssignmentReturn | null;
    return saved && Date.now() - saved.at < 30 * 60_000 ? saved : null;
  } catch {
    return null;
  }
}

export function writeReturn(value: AssignmentReturn | null): void {
  try {
    if (value) sessionStorage.setItem(KEY, JSON.stringify(value));
    else sessionStorage.removeItem(KEY);
  } catch { /* storage unavailable: the user simply lands on the dashboard */ }
}

export const assignmentReturnGuard: CanActivateFn = () => {
  const router = inject(Router);
  const saved = readReturn();
  if (!saved?.url || saved.userId !== inject(AuthService).user()?.id) return true;
  writeReturn({ ...saved, url: '' }); // redirect once only
  return router.parseUrl(saved.url);
};
