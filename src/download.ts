// Modified by the Internet Archive, 2026-12. See README.md.
// Whole-file downloads with a size limit.

// The body of `res`, or an error if it is longer than `max` bytes.
export async function readCapped(res: Response, max: number, url: string): Promise<Uint8Array> {
  const tooBig = () => new Error(`${url} is larger than ${max} bytes`);
  if (Number(res.headers?.get('content-length')) > max) {
    void res.body?.cancel().catch(() => {});
    throw tooBig();
  }
  // a fetch() of the host's own may answer without a stream
  if (!res.body) {
    const data = new Uint8Array(await res.arrayBuffer());
    if (data.length > max) throw tooBig();
    return data;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > max) {
      void reader.cancel().catch(() => {});
      throw tooBig();
    }
    chunks.push(value);
  }
  const data = new Uint8Array(length);
  let off = 0;
  for (const chunk of chunks) {
    data.set(chunk, off);
    off += chunk.length;
  }
  return data;
}
