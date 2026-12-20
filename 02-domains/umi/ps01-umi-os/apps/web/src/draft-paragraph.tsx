import React, {type ReactNode} from 'react';
import {ApiError} from './shared';
import './draft-paragraph.css';

export type DraftMode = 'qwen' | 'local';
export const readAgain = '页面刚刷新，请再点一次';
export const verifyResult = '结果待核验，请稍后刷新';
export const sourceRefused = '此段不能发送';

export function draftFailure(error: unknown) {
    if (!(error instanceof ApiError)) return verifyResult;
    if (error.message === 'AI_DAILY_LIMIT') return '今日次数已用完';
    if (error.message === 'AI_OUTBOUND_AUDIT_UNAVAILABLE' || error.message === 'AI_REQUEST_IN_PROGRESS' ||
        error.status === 409 || error.status === 408) return verifyResult;
    if (error.message === 'CSRF_REJECTED' || error.status === 401) return readAgain;
    if (error.status === 403 || error.status === 404 || error.message === 'AI_SELECTION_REQUIRED') return sourceRefused;
    if (error.message === 'RELEASE_MAINTENANCE') return '工作台正在维护，请稍后生成';
    if (error.message.startsWith('AI_')) return 'BASE-01（OpenAI / Gemini）暂时不可用';
    return verifyResult;
}

export function generationFailure(error: unknown, sent: boolean, current: boolean) {
    if (sent) return current ? draftFailure(error) : verifyResult;
    return error instanceof ApiError && [403,404].includes(error.status) ? draftFailure(error) : readAgain;
}

function outboundCharacters(text: string) {
    // The adapter sends at most 6,000 complete UTF-8 bytes of the original.
    let bytes = 0, characters = 0;
    for (const char of text) {
        const code = char.codePointAt(0)!;
        bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
        if (bytes > 6000) break;
        characters++;
    }
    return characters;
}

export function DraftParagraph({text, selected, mode, locked, generating, readyDraft, notice, choose, generate, children}:{
    text:string; selected:boolean; mode:DraftMode; locked:boolean; generating:boolean; notice:string;
    readyDraft?:boolean; choose:()=>void; generate:()=>void; children?:ReactNode;
}) {
    return <div className="draft-paragraph">
        <button type="button" className="draft-source" aria-pressed={selected} disabled={locked} onClick={choose}>{text}</button>
        {(selected || notice) && <div className="draft-controls">
            {selected && !readyDraft && <button type="button" className="primary" disabled={locked || generating} onClick={generate}>
                {generating ? '正在生成…' : mode === 'qwen' ? '让BASE-01（OpenAI / Gemini）生成草稿' : '本地演示生成'}</button>}
            {selected && !readyDraft && mode === 'qwen' && <small>将发送这一段，约 {outboundCharacters(text)} 字</small>}
            {notice && <p role="status" className="draft-notice">{notice}</p>}
        </div>}
        {children}
    </div>;
}
