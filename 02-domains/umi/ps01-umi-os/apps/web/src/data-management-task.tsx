import { useCallback, useState } from 'react';
import { usePrivateRead, useViewport } from './meetings';
import { deletedRef, type RefEntry } from './learning-model';

export function DeletedTaskSources({ id, space }: { id: string; space: string }) {
    const [hidden, setHidden] = useState(false);
    const deny = useCallback(() => setHidden(true), []);
    const viewport = useViewport(deny);
    const result = usePrivateRead<{ id: string; workspace_id: string; source_refs: RefEntry[] }>(
        hidden ? null : '/api/v1/tasks/' + encodeURIComponent(id) + '?' + new URLSearchParams({ workspace_id: space }), viewport, 0, deny);
    const task = result.value;
    if (task?.id !== id || task.workspace_id !== space || !task.source_refs.some(deletedRef)) return null;
    return <section aria-label="已删除的任务来源"><h3>任务来源</h3><p>来源已删除</p></section>;
}
