import {evidenceFor, resolvePlan} from './evidence.mjs';
import {engineeringTools, runEngineeringTool} from './engineering-tools.mjs';
import {FluxError} from './errors.mjs';
import {describeEvidence} from './memory.mjs';

export const MAX_TOOL_ROUNDS = 3;
export const MAX_TOOL_CALLS = 8;
const badToolResponse = () => new FluxError('invalid_tool_response', 'The model returned invalid engineering tool calls.');

export function createFluxAgent({provider, catalog, proposals, buildEvidence = evidenceFor}) {
  return {
    async *answer(context, signal) {
      yield {event: 'accepted', data: {message: 'Reading this project’s design context…'}};
      const cards = buildEvidence(context, catalog);
      const {workflow} = context;
      let plan;
      const pendingPreviews = [];
      if (workflow === 'compare' && !context.comparison) {
        plan = {focus: 'comparison', evidence_ids: [cards.find(card => card.kind === 'Comparison scope').id]};
      } else {
        yield {event: 'status', data: {message: 'FLUX is selecting evidence…'}};
        const comparison = context.comparison;
        const revisionScope = comparison && {
          baseline: {id: comparison.baseline.id, label: comparison.baseline.label},
          target: {id: comparison.target.id, label: comparison.target.label},
        };
        const tools = engineeringTools(context, catalog, proposals);
        const schemas = Array.from(tools.values(), entry => entry.schema);
        const initialCards = cards.slice();
        const continuation = [], callIds = new Set();
        for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
          signal.throwIfAborted();
          const enabled = round < MAX_TOOL_ROUNDS && callIds.size < MAX_TOOL_CALLS;
          const step = await provider.step({project: context.project, workflow, question: context.question,
            revisionScope, history: context.history, advisory: context.memory?.advisory, cards:initialCards, signal, continuation, tools:schemas, toolsEnabled:enabled});
          if (!step.calls?.length) { plan = step.plan; break; }
          if (!enabled || step.calls.length > MAX_TOOL_CALLS - callIds.size) {
            throw new FluxError('tool_limit', 'FLUX reached the engineering tool limit. Try a narrower question.');
          }
          for (const call of step.calls) {
            if (typeof call.call_id !== 'string' || !/^[\w-]{1,100}$/.test(call.call_id) ||
                callIds.has(call.call_id) || typeof call.name !== 'string' || !/^[\w-]{1,64}$/.test(call.name) ||
                typeof call.arguments !== 'string' || call.arguments.length > 2048) throw badToolResponse();
            callIds.add(call.call_id);
          }
          continuation.push(...step.output);
          for (const {call_id, name, arguments: args} of step.calls) {
            signal.throwIfAborted();
            const entry = tools.get(name);
            const label = entry?.activity ?? 'Checking requested engineering tool';
            yield {event: 'tool_activity', data: {id:call_id, label, status:'running'}};
            const result = runEngineeringTool(entry, args);
            const {artifact, error, data, evidence, proposal, table} = result;
            const card = error
              ? {kind:'Tool limitation', text:error.message, ...(error.source && {source:error.source})}
              : evidence;
            const id = 'e' + (cards.length + 1);
            cards.push({...card, id});
            continuation.push({
              type:'function_call_output', call_id,
              output:JSON.stringify({ok:!error, evidence_id:id, evidence:{id, ...card}, ...(error ? {error} : {data})}),
            });
            yield {event: 'tool_activity', data: {id:call_id, label,
              status:error ? 'unavailable' : 'completed', ...(error && {message:error.message})}};
            if (proposal) pendingPreviews.push(proposal);
            if (table) yield {event:'component_table', data:table};
            if (artifact) yield {event:'report_artifact', data:artifact};
          }
        }
      }
      const result = resolvePlan(plan, cards, workflow);
      if (!result) throw new FluxError('invalid_plan', 'FLUX could not verify the evidence selected by the model. Please retry.');
      const presentation = context.memory?.presentation && describeEvidence(context.memory.presentation, result.cards);
      yield {event: 'answer', data: {title: result.title, ...(presentation && {presentation})}};
      for (const proposal of pendingPreviews) yield {event:'design_proposal', data:proposal};
      for (const card of result.cards) yield {event: 'evidence', data: card};
      yield {event: 'completed', data: {}};
    },
  };
}
