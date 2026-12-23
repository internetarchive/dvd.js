// Modified by the Internet Archive, 2026-12. See README.md.

// A request that came back with a status other than success.
export class HttpError extends Error {
  status: number;
  url: string;

  constructor(status: number, statusText: string, url: string) {
    super(`${status} ${statusText} for ${url}`);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
  }
}
