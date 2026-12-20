/**
 * Run in the rendered document, for example page.evaluate(auditUxCraft, {track:'workbench'}).
 * For a public flagship use track:'public'. Results contain counts, never page copy or IDs.
 * Standalone function so Playwright or CDP may serialize it without bundling imports.
 */
export function auditUxCraft({track='workbench'}={}) {
  if (!['workbench','public'].includes(track)) throw new TypeError('Unknown design track');
  const doc=document, root=doc.documentElement;
  const visible=element=>element.getClientRects().length>0 &&
    element.checkVisibility({opacityProperty:true,visibilityProperty:true});
  const all=selector=>[...doc.querySelectorAll(selector)].filter(visible);
  const displayedFields=all('textarea,input:not([type=password]):not([type=hidden])').filter(el=>!['checkbox','radio','file'].includes(el.type));
  const text=[doc.body.innerText,...displayedFields.map(el=>el.value||el.placeholder||'')].join('\n');
  const uuidMatches=text.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi)??[];
  const testNames=text.match(/Umi\s*本机测试|demo-ops-|验收机会卡|个人影子空间/gi)??[];
  const drawers=all('.mwb-drawer'),textareas=drawers.map(el=>[...el.querySelectorAll('textarea')].filter(visible).length);
  const headings=all('h1'),serif=h=>/(^|,)\s*["']?(Sitka Display|Noto Serif SC)["']?\s*(,|$)/i.test(getComputedStyle(h).fontFamily);
  const checks={
    rawUuids:uuidMatches.length,
    testNames:testNames.length,
    overflowPixels:Math.max(0,root.scrollWidth-root.clientWidth),
    crowdedDrawers:textareas.filter(count=>count>2).length,
    missingSerifHeading:track==='workbench'?(headings.length?headings.filter(h=>!serif(h)).length:1):0,
    internalSidebarsOnPublic:track==='public'?doc.querySelectorAll('.mwb-sidebar').length:0,
  };
  return {ok:Object.values(checks).every(value=>value===0),checks,visibleDrawerTextareas:textareas,viewport:{width:root.clientWidth,height:root.clientHeight}};
}
