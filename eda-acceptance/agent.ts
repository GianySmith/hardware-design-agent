import type { Design } from './exports.ts';
import { existsSync } from 'node:fs';
import { parseRequirements } from './requirements.ts';

export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export type Reply = { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] };
export type Message = { role: 'system' | 'user'; content: string } | Reply |
  { role: 'tool'; tool_call_id: string; content: string };
export type ToolDefinition = { type: string; function: { name: string; description: string; parameters: Record<string, unknown> } };
export type Complete = (messages: Message[], toolDefinitions: ToolDefinition[]) => Promise<Reply>;

export function modelJsonText(content: string | null): string {
  const text = content?.trim() ?? '';
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
  return fenced?.[1] ?? text;
}

const tools = [
  { type: 'function', function: { name: 'lookup_baseline_parts',
    description: '按基准版位号查询器件；references 为空时列出基准版的位号。',
    parameters: { type: 'object', additionalProperties: false, required: ['references'],
      properties: { references: { type: 'array', items: { type: 'string' }, maxItems: 20 } } },
  } },
  { type: 'function', function: { name: 'list_baseline_nets',
    description: '列出基准版网表里的网络名和各网络引脚数。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  } },
];

const instructions = `你将 PCB 改版需求转成 JSON 检查项。使用只读工具查询基准工程，尤其要核实需求里的位号和网络。
输出对象包含 checks、questions 和 sources 三个数组。sources 按 checks 顺序逐项逐字引用用户原文，每项一个连续原文片段。原文中每个句子都要有引用对应，保留否定、对象、数值和所有限制。无法表达的要求写入 questions。允许的检查项形式如下：
{"type":"set_value","designator":"基准版位号","expected":"目标标称容值，例如 100nF"}
{"type":"keep_connectivity","networks":"all"} 或 {"type":"keep_connectivity","networks":["基准版网络名"]}
{"type":"allow_material_replacement","designator":"基准版位号"}
{"type":"allow_renumber"}
用户明确给出从某个容值改起时，在 set_value 里保留 previous，例如 "previous":"10nF"。
只有用户明确允许指定电容采用满足目标容值并保留原封装的替代料时，才返回 allow_material_replacement。它必须和同一位号的 set_value 一起使用。只要求改标称值时，不得推断换料获准。
只有用户明确允许所有器件重排位号时才返回 allow_renumber。用户要求全板保持连线时用 all，指定网络时用真实网络名。
如果目标含糊、约束超出支持范围或找不到基准位号或网络，把需要用户确认的问题写入 questions。不要猜测，不要悄悄省略约束。
检查项描述需求，验收状态与料号规格由本地程序判定。你的 JSON 只包含约定字段。`;

function toolResult(call: ToolCall, baseline: Design) {
  try {
    const args: unknown = JSON.parse(call.function.arguments);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error();
    if (call.function.name === 'lookup_baseline_parts' && Object.keys(args).length === 1 &&
        'references' in args && Array.isArray(args.references) && args.references.length <= 20 &&
        args.references.every(ref => typeof ref === 'string' && ref.length <= 80)) {
      const refs = new Set(baseline.parts.map(part => part.designator));
      if (!args.references.length) return { references: Array.from(refs).sort() };
      return args.references.map(ref => ({ designator: ref, exists: refs.has(ref),
        interpretationHint: baseline.materials.get(ref)?.displayedValue || undefined,
        footprint: baseline.materials.get(ref)?.footprint || undefined }));
    }
    if (call.function.name === 'list_baseline_nets' && Object.keys(args).length === 0) {
      return baseline.nets.map(net => ({ name: net.name, pinCount: net.members.length }));
    }
  } catch {
    return { error: '工具参数不是有效的 JSON 对象' };
  }
  return { error: '工具或参数不受支持，请按定义重试' };
}

export async function planRequirements(text: string, baseline: Design, complete: Complete) {
  if (!text.trim() || text.length > 4000) throw new Error('需求应包含 1 到 4000 个字符');
  const messages: Message[] = [{ role: 'system', content: instructions }, { role: 'user', content: text }];
  const seenCalls = new Set<string>();
  const queried: string[] = [];
  let corrections = 0;
  for (let turn = 0; turn < 6; turn++) {
    const reply = await complete(messages, tools);
    if (reply.tool_calls?.length) {
      if (seenCalls.size + reply.tool_calls.length > 12) throw new Error('模型查询工程的次数超过上限');
      messages.push(reply);
      for (const call of reply.tool_calls) {
        if (seenCalls.has(call.id)) throw new Error('模型重复使用工具调用 ID');
        seenCalls.add(call.id);
        queried.push(call.function.name);
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(toolResult(call, baseline)) });
      }
      continue;
    }
    try {
      return { plan: parseRequirements(modelJsonText(reply.content), baseline), queried };
    } catch {
      if (++corrections > 2) throw new Error('模型未能生成有效检查项，请提供准确的位号、容值或网络名');
      messages.push(reply, { role: 'user', content: '上一次 JSON 未通过本地校验。只使用约定字段和工程中的真实位号或网络名，无法识别时填写 questions。' });
    }
  }
  throw new Error('模型未在限定轮次内完成需求解析');
}

export function configureModel(env = process.env, options: {
  maxTokens?: number;
  onResponse?: (metadata: { id?: string; model?: string; created?: number; usage?: unknown; systemFingerprint?: string }) => void;
} = {}) {
  const custom = env.EDA_AGENT_BASE_URL || env.EDA_AGENT_API_KEY || env.EDA_AGENT_MODEL;
  const baseUrl = custom ? env.EDA_AGENT_BASE_URL : 'https://api.deepseek.com';
  const key = custom ? env.EDA_AGENT_API_KEY : env.DEEPSEEK_API_KEY;
  const model = custom ? env.EDA_AGENT_MODEL : 'deepseek-flash';
  if (!baseUrl?.trim() || !key?.trim() || !model?.trim()) {
    throw new Error('请配置 DEEPSEEK_API_KEY，或同时配置 EDA_AGENT_BASE_URL、EDA_AGENT_API_KEY、EDA_AGENT_MODEL');
  }
  const base = new URL(baseUrl.trim());
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('模型 API 基址应为 HTTPS 地址，不含认证信息、查询参数或片段');
  }
  const address = base.href.replace(/\/+$/, '');
  const endpoint = new URL(address.endsWith('/chat/completions') ? address : address + '/chat/completions');
  const modelId = model.trim();
  const timeout = Number(env.EDA_AGENT_TIMEOUT_MS?.trim() || 90000);
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647)
    throw new Error('EDA_AGENT_TIMEOUT_MS 应填写有效的正整数毫秒数');
  const deepSeek = endpoint.hostname === 'api.deepseek.com';
  const dashScopeQwen = /^dashscope(?:-intl|-us)?\.aliyuncs\.com$/.test(endpoint.hostname) &&
    /^qwen(?:3\.[5-9]|4)-(?:flash|plus|max|35b-a3b)(?:-|$)/i.test(modelId);
  const zhipuGlm45 = ['open.bigmodel.cn', 'api.z.ai'].includes(endpoint.hostname) && /^glm-4\.5(?:-|$)/i.test(modelId);
  const providerOptions = deepSeek || zhipuGlm45 ? { thinking: { type: 'disabled' } }
    : dashScopeQwen ? { enable_thinking: false } : {};
  const complete: Complete = async (messages, toolDefinitions) => {
    if (env.EDA_AGENT_CANCEL_FILE && existsSync(env.EDA_AGENT_CANCEL_FILE)) throw new Error('任务已停止');
    const signal = AbortSignal.timeout(timeout);
    const requestFormat = toolDefinitions.length ? { tools: toolDefinitions, tool_choice: 'auto' }
      : deepSeek ? { response_format: { type: 'json_object' } } : {};
    let payload;
    try {
      const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.trim()}` },
        body: JSON.stringify({ model: modelId, messages, ...requestFormat, ...providerOptions,
          temperature: 0, max_tokens: options.maxTokens ?? 800 }),
      });
      if (!response.ok) throw new Error(`模型接口请求失败（HTTP ${response.status}）`);
      payload = await response.json();
    } catch (error) {
      if (signal.aborted) throw new Error(`模型接口在 ${timeout / 1000} 秒内未返回完整响应`, { cause: error });
      throw error;
    }
    options.onResponse?.({ id: payload?.id, model: payload?.model, created: payload?.created, usage: payload?.usage,
      systemFingerprint: payload?.system_fingerprint });
    if (env.EDA_AGENT_CANCEL_FILE && existsSync(env.EDA_AGENT_CANCEL_FILE)) throw new Error('任务已停止');
    const choice = payload?.choices?.[0];
    const reply = choice?.message;
    if (!reply || (choice.finish_reason !== 'stop' && choice.finish_reason !== 'tool_calls') ||
        (reply.content != null && typeof reply.content !== 'string') ||
        (reply.tool_calls != null && (!Array.isArray(reply.tool_calls) || !reply.tool_calls.every((call: ToolCall) =>
          call?.type === 'function' && typeof call.id === 'string' && call.id.length > 0 &&
          typeof call.function?.name === 'string' && typeof call.function?.arguments === 'string')))) {
      throw new Error('模型接口返回了不完整或不支持的消息');
    }
    return { role: 'assistant', content: reply.content ?? null, ...(reply.tool_calls?.length ? { tool_calls: reply.tool_calls } : {}) };
  };
  return { model: modelId, complete };
}
