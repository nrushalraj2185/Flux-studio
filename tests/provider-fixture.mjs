const encode = data => new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n');

export function providerResponse(plan) {
  const text = JSON.stringify(plan);
  const stream = new ReadableStream({start(controller) {
    controller.enqueue(encode({type: 'response.output_text.delta', delta: text.slice(0, 10)}));
    controller.enqueue(encode({type: 'response.output_text.delta', delta: text.slice(10)}));
    controller.enqueue(encode({type: 'response.completed', response:{id:'resp_fixture', status:'completed',
      output:[{type:'message', id:'msg_fixture', status:'completed', role:'assistant',
        content:[{type:'output_text', text, annotations:[]}]}]}}));
    controller.close();
  }});
  return new Response(stream, {headers: {'Content-Type': 'text/event-stream'}});
}

export function parseProviderInput(init) {
  const body = JSON.parse(init.body);
  return {body, ...JSON.parse(body.input[0].content)};
}

export function functionCalls(calls, {reasoning = null} = {}) {
  const output = calls.map(({name, args, id}) => ({
    type:'function_call', id:'fc_' + id, status:'completed', call_id:id, name, arguments:typeof args === 'string' ? args : JSON.stringify(args),
  }));
  if (reasoning) {
    const {encrypted_content, ...terminalReasoning} = reasoning;
    output.splice(1, 0, terminalReasoning);
  }
  const body = new ReadableStream({start(controller) {
    if (reasoning) controller.enqueue(encode({type:'response.output_item.done', item:reasoning}));
    controller.enqueue(encode({type:'response.completed', response:{id:'resp_tool', status:'completed', output}}));
    controller.close();
  }});
  return new Response(body, {headers:{'Content-Type':'text/event-stream'}});
}

export const designPatch = changes => ({topology:null, vin_min_v:null, vin_max_v:null, vout_v:null,
  iout_a:null, ripple_v:null, efficiency:null, ...changes});
