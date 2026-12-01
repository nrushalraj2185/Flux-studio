import {FluxError} from './errors.mjs';
import {object, resolveProjectContext} from './context.mjs';
import {resolveMemory} from './memory.mjs';
import {readProposalBase} from './proposals.mjs';

const maxBytes = 48 * 1024;
const invalid = message => new FluxError('invalid_request', message, 422);

export async function readTurn(request, timeoutMs = 10_000) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new FluxError('unsupported_type', 'Send a JSON request.', 415);
  }
  if (!request.body) throw invalid('A question and applied design are required.');
  if (Number(request.headers.get('content-length')) > maxBytes) {
    throw new FluxError('request_too_large', 'The FLUX request exceeds the size limit.', 413);
  }
  const reader = request.body.getReader();
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([request.signal, deadline]);
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, {once:true});
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let size = 0, text = '';
  try {
    signal.throwIfAborted();
    for (;;) {
      const {done, value} = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new FluxError('request_too_large', 'The FLUX request exceeds the size limit.', 413);
      text += decoder.decode(value, {stream: true});
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (deadline.aborted) throw new FluxError('request_timeout', 'Timed out reading the FLUX request.', 408);
    if (error instanceof FluxError) throw error;
    throw invalid('Send a valid UTF-8 JSON request.');
  } finally {
    signal.removeEventListener('abort', cancel);
    if (size > maxBytes) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function turnContext(input, projectId, catalog) {
  if (!object(input) || typeof input.question !== 'string' || !input.question.trim() || input.question.length > 2000) {
    throw invalid('Enter a question between 1 and 2,000 characters.');
  }
  if (!['ask', 'design', 'review', 'compare'].includes(input.workflow)) throw invalid('Select a valid FLUX workflow.');
  if (!Array.isArray(input.history) || input.history.length > 6) {
    throw invalid('Send at most six completed turns from this project.');
  }
  const history = input.history.map(turn => {
    if (!object(turn) || typeof turn.question !== 'string' || turn.question.length > 2000
        || typeof turn.answer !== 'string' || turn.answer.length > 2000) {
      throw invalid('The conversation history is invalid.');
    }
    if (turn.projectId !== projectId) {
      throw new FluxError('project_scope', 'Conversation history belongs to a different project.', 403);
    }
    return {question: turn.question, answer: turn.answer};
  });
  const context = resolveProjectContext(input.context, projectId, input.workflow, catalog);
  const proposalBase = input.workflow === 'design'
    ? readProposalBase(input.context.base, input.context.base?.requirements, catalog) : null;
  if (proposalBase && (proposalBase.headNumber !== context.savedRevisionCount || context.draft.mode === 'applied'
      && JSON.stringify(proposalBase.requirements) !== JSON.stringify(context.draft.report.requirements))) {
    throw invalid('The design context and applied revision do not match.');
  }
  return {question: input.question.trim(), workflow: input.workflow, history: input.workflow === 'ask' ? history : [],
    memory:resolveMemory(input.memory, projectId, input.workflow),
    proposalBase, ...context};
}
