import spec from './contracts.json' with { type: 'json' };

export type KeyName = keyof typeof spec.primary_keys;
export type Id<K extends KeyName> = string & { readonly __key: K };
export type UmiTask = Readonly<{
  source_domain: 'work' | 'external';
  codename_summary: string;
  due_at: string;
  deep_link: string;
}>;

export function validateKey<K extends KeyName>(name: K, value: unknown): Id<K> {
  const rule = name === 'contract_id' ? spec.contract_id_pattern : spec.uuid4_pattern;
  if (!Object.hasOwn(spec.primary_keys, name) || typeof value !== 'string' || !new RegExp(rule).test(value))
    throw new Error('INVALID_KEY');
  return value as Id<K>;
}

// Input is a JSON data object. Return a fresh frozen object with only validated primitives.
export function validateTask(input: unknown): UmiTask {
  const invalid = new Error('INVALID_UMI_TASK');
  const schema = spec.umi_task;
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype ||
      Reflect.ownKeys(input).length !== schema.required.length ||
      schema.required.some(k => typeof Object.getOwnPropertyDescriptor(input, k)?.value !== 'string'))
    throw invalid;

  const { source_domain, codename_summary, due_at, deep_link } = input as UmiTask;
  const rule = schema.oneOf.find(r => r.properties.source_domain.const === source_domain)?.properties;
  if (!rule || !rule.codename_summary.enum.includes(codename_summary) ||
      typeof deep_link !== 'string' || !new RegExp(rule.deep_link.pattern).test(deep_link) ||
      typeof due_at !== 'string' || !new RegExp(schema.properties.due_at.pattern).test(due_at) ||
      !Number.isFinite(Date.parse(due_at)) ||
      new Date(due_at).toISOString().replace('.000Z', 'Z') !== due_at) throw invalid;
  return Object.freeze({source_domain, codename_summary, due_at, deep_link});
}
