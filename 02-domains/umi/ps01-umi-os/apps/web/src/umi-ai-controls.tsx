import {useCallback, useEffect, useRef, useState} from 'react';
import {umiRequest} from './umi-request';
import './umi-ai.css';

export {umiRequest};
export type ModelChoice = {provider: string; model: string};
export type AiRunResult = {
  text: string; english?: string; json?: unknown; provider_used: string; model_used: string; latency_ms: number; mode: string;
  model_attribution?: 'request' | 'provider'; provider_reported_model?: string | null;
};
export type RouteSlot = ModelChoice & {
  default: ModelChoice;
  step_up_choices: ModelChoice[];
  pricing: {input: number | null; output: number | null; cached: number | null; currency: string; per_tokens: number};
};
type UsageCounts = {calls: number; known_cost_usd: number | null; known_cost_cny: number | null; unknown_cost_calls: number};
type LedgerEntry = {
  at: string; slot: string; desk: string; provider: string; model: string; mode: string;
  status: 'pending' | 'succeeded' | 'failed'; latency_ms: number | null; cost_usd: number | null; cost_cny: number | null;
};
export type Usage = UsageCounts & {by_provider: Record<string, UsageCounts & {input_tokens: number; output_tokens: number}>; recent?: LedgerEntry[]};
export type Routing = {
  privacy_audit?: {checks:{id:string;status:string;label:string;detail:string}[]};
  mode: string;
  slots: Record<string, RouteSlot>;
  providers: Record<string, {enabled: boolean; configured: boolean; models: string[]; emergency_only?: boolean}>;
  usage: Usage & {by_desk?: Record<string, Usage>};
};
export const slotLabels: Record<string, string> = {
  FAST_TRIAGE: '高频初筛',
  DEEP_REASONING_AND_LEGAL: '深度推理与审查',
  BILINGUAL_COPY_AND_ROLEPLAY: '双语文案与对练',
  VISION_OCR_AND_INSPECTION: '图像识别与核验',
  AUDIO_TRANSCRIBE: '语音转写',
};
export const providerLabels: Record<string, string> = {openai: 'OpenAI', gemini: 'Gemini', bailian: '阿里百炼'};
export const modeLabel = (mode: string) => mode === 'deterministic_stub' ? '本机模拟' : mode === 'live' ? '真实网关' : '模式待核';
export const describeError = (reason: unknown) => reason instanceof Error ? reason.message : '请求未完成，请重试。';
export const choiceKey = (choice: ModelChoice) => choice.provider + ':' + choice.model;
export const routeChoices = (route: RouteSlot) => Array.from(
  new Map([route, route.default, ...route.step_up_choices].map(choice => [choiceKey(choice), {provider: choice.provider, model: choice.model}])).values(),
);
export function useRouting() {
  const [data, setData] = useState<Routing>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    setLoading(true);
    setError('');
    try {
      const result = await umiRequest<Routing>('ai/routing');
      if (sequence.current === current) setData(result);
    } catch (reason) {
      if (sequence.current === current) {setData(undefined); setError(describeError(reason));}
    } finally {
      if (sequence.current === current) setLoading(false);
    }
  }, []);
  useEffect(() => {void refresh(); return () => {++sequence.current;};}, [refresh]);
  return {data, error, loading, refresh};
}
export function useRunModel(slot: string) {
  const {data, loading, error, refresh} = useRouting();
  const [selection, select] = useState<{slot: string; key: string}>();
  const route = data?.slots[slot];
  const choices = route ? routeChoices(route) : [];
  const override = selection?.slot === slot ? choices.find(choice => choiceKey(choice) === selection.key) : undefined;
  const selector = <div className="umi-model-pill">
    {route ? <label>本次模型<select value={override ? choiceKey(override) : ''} onChange={event => select({slot, key: event.target.value})}>
      <option value="">{route.model} · 槽位默认</option>
      {choices.filter(choice => choiceKey(choice) !== choiceKey(route)).map(choice => <option key={choiceKey(choice)} value={choiceKey(choice)}>{providerLabels[choice.provider] ?? choice.provider} · {choice.model}</option>)}
    </select></label> : <span role="status">{loading ? '正在读取模型…' : error || '此槽位暂不可用。'}</span>}
    {data && <small>{modeLabel(data.mode)}</small>}
    {!route && !loading && <button type="button" className="mwb-btn-secondary" onClick={() => void refresh()}>重新读取模型</button>}
  </div>;
  return {override, selector, ready: Boolean(route) && !loading};
}
export function ActualModelBadge({result}: {result: AiRunResult}) {
  const reported = result.model_attribution === 'provider' ? result.provider_reported_model : null;
  return <small className="umi-model-badge">{reported ? '执飞模型 ' + reported : '请求模型 ' + result.model_used} · {providerLabels[result.provider_used] ?? result.provider_used} · {(result.latency_ms / 1000).toFixed(1)} 秒 · {modeLabel(result.mode)}</small>;
}
