import {createFluxAgent} from './agent.mjs';
import {FluxError} from './errors.mjs';
import {openAI} from './openai.mjs';
import {projectIdPattern} from './context.mjs';
import {readTurn, turnContext} from './request.mjs';
import {createProposalService} from './proposals.mjs';

const noStore = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'};
const payload = error => ({code: error.code, message: error.message});
const errorResponse = error => Response.json(payload(error), {status: error.status, headers: noStore});
const encoder = new TextEncoder();

export function createFluxRoute({apiKey, model = 'gpt-4.1-mini', catalog, fetchImpl, timeoutMs = 35_000}) {
  const proposals = createProposalService(catalog);
  const agent = createFluxAgent({provider: openAI({apiKey, model, fetchImpl}), catalog, proposals});
  let active = 0;
  return async request => {
    const url = new URL(request.url);
    const match = /^\/api\/v1\/projects\/([^/]+)\/flux\/(turns|proposals\/(apply|undo))$/.exec(url.pathname);
    if (!match || !projectIdPattern.test(match[1])) return errorResponse(new FluxError('not_found', 'FLUX route not found.', 404));
    if (request.method !== 'POST') return errorResponse(new FluxError('method', 'Use POST for a FLUX turn.', 405));
    const origin = request.headers.get('origin');
    if ((origin && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
      return errorResponse(new FluxError('origin', 'Open FLUX from CircuitFlux Studio.', 403));
    }
    if (match[3]) {
      try {
        const result = proposals.approve(match[1], match[3], await readTurn(request));
        return Response.json(result, {headers:noStore});
      } catch (error) {
        if (!(error instanceof FluxError)) throw error;
        return errorResponse(error);
      }
    }
    if (!apiKey) return errorResponse(new FluxError('not_configured', 'FLUX needs a server-side OpenAI API key. Configure OPENAI_API_KEY and restart the server.', 503));
    let context;
    try { context = turnContext(await readTurn(request), match[1], catalog); }
    catch (error) {
      if (!(error instanceof FluxError)) throw error;
      return errorResponse(error);
    }
    if (active >= 4) return errorResponse(new FluxError('busy', 'FLUX is handling too many requests. Wait and retry.', 429));
    active++;
    const stop = new AbortController();
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([request.signal, stop.signal, timeout]);
    const events = agent.answer(context, signal);
    let released = false;
    function release() {
      if (released) return;
      released = true;
      active--;
    }
    const stream = new ReadableStream({
      async pull(controller) {
        try {
          if (signal.aborted) throw signal.reason;
          const {value, done} = await events.next();
          if (done) { release(); controller.close(); return; }
          controller.enqueue(encoder.encode(`event: ${value.event}\ndata: ${JSON.stringify(value.data)}\n\n`));
        } catch (error) {
          release();
          if (stop.signal.aborted) return;
          await events.return().catch(() => {});
          const failure = timeout.aborted ? new FluxError('timeout', 'FLUX timed out waiting for the model. Please retry.')
            : error instanceof FluxError ? error : new FluxError('provider_failed', 'FLUX could not complete the model request. Please retry.');
          controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify(payload(failure))}\n\n`));
          controller.close();
        }
      },
      async cancel() {
        stop.abort();
        release();
        await events.return().catch(() => {});
      },
    });
    return new Response(stream, {headers: {
      ...noStore, 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no',
    }});
  };
}
