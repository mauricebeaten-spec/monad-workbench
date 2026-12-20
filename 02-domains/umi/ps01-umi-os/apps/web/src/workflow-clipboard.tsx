export async function copyLocalText(text:string, fallback:'selection'|'manual'='selection') {
    try {
        await navigator.clipboard.writeText(text);
        return;
    } catch (e) {
        if(fallback==='manual')throw e;
        const active=document.activeElement instanceof HTMLElement?document.activeElement:null;
        const field=document.createElement('textarea');
        field.value=text;
        field.readOnly=true;
        field.tabIndex=-1;
        field.style.cssText='position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0;pointer-events:none';
        (active?.closest('dialog[open]')??document.body).appendChild(field);
        try {
            field.focus({preventScroll:true});
            field.select();
            if(!document.execCommand('copy'))throw Error('复制失败，请检查浏览器的剪贴板权限。');
        } finally {
            field.remove();
            if(active?.isConnected)active.focus({preventScroll:true});
        }
    }
}
