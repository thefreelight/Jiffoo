// A relative URL is a browser build setting. The API identity tests need the
// API's normal absolute default; Shop and Admin builds retain their own input.
export function apiVerificationEnvironment(environment) {
  const apiEnvironment = { ...environment };
  if (apiEnvironment.NEXT_PUBLIC_API_URL?.trim().startsWith('/')) delete apiEnvironment.NEXT_PUBLIC_API_URL;
  return apiEnvironment;
}

export function verificationCleanup({ stopStorage, releasePorts, report }) {
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    for (const [name, close] of [['upload storage', stopStorage], ['port reservations', releasePorts]]) {
      try { close(); }
      catch (error) { report(name, error); }
    }
  };
}
