import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
import {auditUxCraft} from '../../../../../01-kernel/design-system/ux-craft-audit.mjs';

const browser=await chromium.launch({channel:'msedge',headless:true});
try {
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const identifier='12345678-1234-4000-8000-000000001234';
  await page.setContent(`<style>h1{font-family:"Sitka Display",serif}</style>
    <h1>我的工作台</h1><a href="/${identifier}">#1234</a>
    <section hidden>${identifier} Umi 本机测试</section>
    <div class="mwb-drawer"><textarea></textarea><textarea hidden></textarea></div>`);
  const run=(track='workbench')=>page.evaluate(auditUxCraft,{track});
  assert.equal((await run()).ok,true);
  await page.locator('.mwb-drawer textarea').first().fill(identifier);
  await page.locator('section').evaluate(el=>el.hidden=false);
  await page.locator('.mwb-drawer').evaluate(el=>el.insertAdjacentHTML('beforeend','<textarea></textarea><textarea></textarea>'));
  await page.addStyleTag({content:'h1{font-family:Arial,sans-serif} body{min-width:420px}'});
  const {checks,visibleDrawerTextareas}=await run();
  assert.equal(checks.rawUuids,2);
  assert.equal(checks.testNames,1);
  assert.equal(checks.missingSerifHeading,1);
  assert.ok(checks.overflowPixels>=30);
  assert.equal(checks.crowdedDrawers,1);
  assert.deepEqual(visibleDrawerTextareas,[3]);
  await page.setContent('<h1>品牌主页</h1>');
  assert.equal((await run('public')).ok,true);
  await page.locator('body').evaluate(el=>el.insertAdjacentHTML('beforeend','<nav class="mwb-sidebar"></nav>'));
  assert.equal((await run('public')).checks.internalSidebarsOnPublic,1);
  console.log('Edge 巡检夹具通过。覆盖短码、隐藏内容、测试名称、横向溢出、字体、抽屉和官网轨道。');
} finally {
  await browser.close();
}
