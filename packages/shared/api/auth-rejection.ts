/** Classify Core authentication responses without assigning any session policy. */
export function isCoreAuthRejection(status: number | undefined, code: string | undefined): boolean {
  return status === 401 && ['UNAUTHORIZED', 'INVALID_TOKEN', 'SESSION_REVOKED', 'REFRESH_FAILED', 'LOGIN_FAILED'].includes(code ?? '')
    || status === 403 && code === 'ACCOUNT_INACTIVE';
}
