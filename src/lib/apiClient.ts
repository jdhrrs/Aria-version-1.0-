export function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('X-Aria-Client')) {
    headers.set('X-Aria-Client', '1');
  }
  return fetch(input, {
    ...init,
    headers,
  });
}
