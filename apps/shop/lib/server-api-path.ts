export function storefrontApiPath(path: string, deployment: string | undefined): string {
  if (deployment === 'self-hosted') {
    if (path === '/api/v1' || path.startsWith('/api/v1/')) return path;
    const endpoint = path.startsWith('/api/') ? path.slice('/api'.length) : path;
    return `/api/v1${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
  }
  if (path.startsWith('/api/')) return path;
  return path.startsWith('/') ? `/api${path}` : `/api/${path}`;
}
