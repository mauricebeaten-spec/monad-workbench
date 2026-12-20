import {isDeepStrictEqual} from 'node:util';
import {assertFields, choice, privateAlias, privateText, literalMarkdown, problem} from './privacy.mjs';

const tags = {friend:'朋友', books:'阅读', sports:'运动', learning:'学习', travel:'旅行', community:'社区', arts:'文艺'};
const categories = {idea:'灵感', journal:'日常观察', learning:'学习笔记', commitment:'私人承诺'};
const sources = {text:'文字', voice:'语音'};

function dateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw problem('INPUT');
  const millis = Date.parse(value);
  if (!Number.isFinite(millis) || new Date(millis).toISOString().slice(0,10) !== value) throw problem('INPUT');
  return value;
}

function today(ctx) {
  return dateOnly(typeof ctx.today === 'function' ? ctx.today() : ctx.today);
}

function idOf(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)) throw problem('INPUT');
  return value;
}

function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw problem('INPUT');
  return value;
}

function dayOf(row) {
  const stamp = new Date(row.updatedAt);
  if (!Number.isFinite(stamp.getTime())) throw problem('INVALID_RECORD', 500);
  return new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Shanghai'}).format(stamp);
}

async function checkedRow(ctx, kind, input) {
  assertFields(input, ['id', 'version']);
  const row = await ctx.get(kind, idOf(input.id));
  if (!row) throw problem('NOT_FOUND', 404);
  if (row.version !== revision(input.version)) throw problem('VERSION_CONFLICT', 409);
  return row;
}

async function save(ctx, kind, input, value) {
  const id = idOf(input.id), version = revision(input.version);
  const old = await ctx.get(kind, id);
  if (old && (old.version === version || old.version === version + 1) && isDeepStrictEqual(old.value, value)) return old;
  if ((old?.version ?? 0) !== version) throw problem('VERSION_CONFLICT', 409);
  return ctx.put(kind, id, value, {version});
}

function contactValue(raw) {
  if (!Array.isArray(raw.tags) || raw.tags.length > Object.keys(tags).length) throw problem('INPUT');
  return {
    alias:privateAlias(raw.alias),
    background:privateText(raw.background, {max:240}),
    promise:privateText(raw.promise, {max:240, optional:true}),
    followUp:raw.followUp === '' ? '' : dateOnly(raw.followUp),
    tags:[...new Set(raw.tags.map(tag => choice(tag, tags)))].sort()
  };
}

function contactItem(row, day) {
  const value = contactValue(row.value);
  const date = value.followUp;
  const reminder = !date ? 'none' : date < day ? 'overdue' : date === day ? 'today' : 'scheduled';
  return {id:idOf(row.id), version:revision(row.version), ...value, reminder};
}

function captureValue(raw) {
  return {source:choice(raw.source, sources), category:choice(raw.category, categories), text:privateText(raw.text, {max:6000})};
}

function captureItem(row) {
  if (row.value.confirmed !== true) throw problem('INVALID_RECORD', 500);
  return {id:idOf(row.id), version:revision(row.version), day:dayOf(row), ...captureValue(row.value), confirmed:true};
}

function card(kind, row, day) {
  const id = idOf(row.id), version = revision(row.version);
  if (kind === 'contact') {
    const c = contactValue(row.value);
    const body = ['---', 'type: personal-contact', 'domain: umi', 'alias: '+JSON.stringify(c.alias), 'updated: '+day,
      'follow_up: '+(c.followUp || 'null'), 'tags: '+JSON.stringify(['Umi/人脉', ...c.tags.map(key => tags[key])]),
      '---', '', '# '+literalMarkdown(c.alias), '', '## 认识背景', literalMarkdown(c.background), '', '## 私人承诺', literalMarkdown(c.promise) || '尚未记录。',
      '', '## 下次联系', c.followUp || '尚未安排。', ''].join('\n');
    return {body, name:'C03_contact_'+id+'_v'+version+'.md'};
  }
  const c = captureItem(row);
  return {body:captureBody(c, day, true), name:'C03_capture_'+id+'_v'+version+'.md'};
}

function captureBody(c, day, confirmed) {
  return ['---', 'type: personal-capture', 'domain: umi', 'date: '+day, 'source: '+c.source, 'category: '+c.category,
    'review: '+(confirmed ? 'owner-confirmed' : 'pending'), 'tags: ["Umi/捕获"]', '---', '', '# '+categories[c.category]+' · '+day, '', literalMarkdown(c.text), ''].join('\n');
}

async function archive(ctx, kind, row) {
  const doc = card(kind, row, dayOf(row));
  const folder = kind === 'contact' ? 'crm' : 'capture';
  const path = await ctx.archive(folder, doc.name, doc.body);
  return {...doc, path};
}

export async function personalAction(action, input = {}, ctx) {
  switch (action) {
    case 'crm.list': {
      assertFields(input);
      const day = today(ctx);
      const items = (await ctx.list('contact')).map(row => contactItem(row, day));
      items.sort((a,b) => (a.followUp || '9999').localeCompare(b.followUp || '9999') || a.alias.localeCompare(b.alias, 'zh-CN'));
      return {items, tags};
    }
    case 'crm.save': {
      assertFields(input, ['id', 'version', 'alias', 'background', 'promise', 'followUp', 'tags']);
      const value = contactValue(input);
      if ((await ctx.list('contact')).some(row => row.id !== input.id && privateAlias(row.value.alias) === value.alias)) throw problem('ALIAS_IN_USE', 409);
      const row = await save(ctx, 'contact', input, value);
      return {item:contactItem(row, today(ctx))};
    }
    case 'crm.preview':
    case 'crm.archive': {
      const row = await checkedRow(ctx, 'contact', input);
      return action === 'crm.archive' ? archive(ctx, 'contact', row) : card('contact', row, dayOf(row));
    }
    case 'capture.list': {
      assertFields(input);
      const rows = await ctx.list('capture');
      return {items:rows.map(captureItem).sort((a,b) => b.day.localeCompare(a.day) || b.id.localeCompare(a.id)), categories};
    }
    case 'capture.preview': {
      assertFields(input, ['source', 'category', 'text']);
      return {body:captureBody(captureValue(input), today(ctx), false)};
    }
    case 'capture.save': {
      assertFields(input, ['id', 'version', 'source', 'category', 'text', 'confirmed'], ['archive']);
      if (input.confirmed !== true || (Object.hasOwn(input, 'archive') && typeof input.archive !== 'boolean')) throw problem('CONFIRM_REQUIRED');
      const row = await save(ctx, 'capture', input, {...captureValue(input), confirmed:true});
      return {item:captureItem(row), ...(input.archive ? await archive(ctx, 'capture', row) : {})};
    }
    case 'capture.archive': {
      const row = await checkedRow(ctx, 'capture', input);
      return archive(ctx, 'capture', row);
    }
    default: return undefined;
  }
}
