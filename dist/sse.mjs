// Both network hops use SSE. Only the server can produce FLUX evidence events.
export async function* readSse(stream, maxEventBytes = 128 * 1024) {
  const reader = stream.pipeThrough(new TextDecoderStream('utf-8', {fatal:true})).getReader();
  const encoder = new TextEncoder();
  const checkSize = frame => {
    if (frame.length > maxEventBytes || encoder.encode(frame).length > maxEventBytes) {
      throw new Error('Event size limit exceeded.');
    }
  };
  let buffer = '', pendingCR = false, exhausted = false;
  try {
    while (true) {
      const {done, value} = await reader.read();
      let chunk = (pendingCR ? '\r' : '') + (value ?? '');
      pendingCR = !done && chunk.endsWith('\r');
      if (pendingCR) chunk = chunk.slice(0, -1);
      buffer += chunk.replace(/\r\n?/g, '\n');
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, boundary);
        checkSize(frame);
        buffer = buffer.slice(boundary + 2);
        const lines = frame.split('\n');
        const data = lines.filter(line => line.startsWith('data:') || line === 'data')
          .map(line => line.slice(5).replace(/^ /, ''));
        if (data.length) {
          const event = lines.filter(line => line.startsWith('event:')).at(-1)?.slice(6).replace(/^ /, '') || 'message';
          yield {event, data: data.join('\n')};
        }
      }
      checkSize(buffer);
      if (done) {
        exhausted = true;
        if (buffer.trim()) throw new Error('Incomplete event stream.');
        return;
      }
    }
  } finally {
    if (!exhausted) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
