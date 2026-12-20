import {test} from 'node:test';
import assert from 'node:assert/strict';
import {plannedLines,dateStamp} from '../../apps/web/src/capture-dates';

const day='2026-12-15';
const cases=[
 ['明天回电','2026-12-16'],
 ['后天下午三点半拿样件','2026-12-17','15:30'],
 ['下周一 09:00 核对排期','2026-12-21','09:00'],
 ['  明日　１５：０８ 买菜  ','2026-12-16','15:08'],
 ['周二 交接','2026-12-15'],
 ['周一 核对','2026-12-21'],
 ['周日 17点05分 去看展','2026-12-20','17:05'],
 ['本周天 傍晚散步','2026-12-20'],
 ['本星期四上午十点开会','2026-12-17','10:00'],
 ['下星期日 中午十二点十五分碰面','2026-12-27','12:15'],
 ['下周六 中午一点半拿车','2026-12-26','13:30'],
 ['今天 23:59 结清','2026-12-15','23:59'],
 ['大后天凌晨两点看球赛','2026-12-18','02:00'],
 ['明晚八点练琴','2026-12-16','20:00'],
 ['今早 8:45 确认','2026-12-15','08:45'],
 ['明早九点一刻钟后复盘',null],
 ['12月31日 记录','2026-12-31'],
 ['2027年1月1号看日出','2027-01-01'],
 ['2027-04-03，回访','2027-04-03'],
 ['- 明天，跟进 2 份样稿','2026-12-16'],
 ['• 后天上午十一点半去接车','2026-12-17','11:30'],
 ['今天 00:00 核对原件','2026-12-15','00:00']
] as const;
for(const [text,date,time] of cases)test('literal '+text,()=>{
 const result=plannedLines(text,'space',day);
 if(!date){assert.equal(result,undefined);return;}
 assert.equal(result!.matched,1);
 assert.deepEqual(result!.rows,[{kind:'TASK',title:text.trim(),workspace_id:'space',due_date:date,...(time?{time_hm:time}:{})}]);
});
test('Monday weeks and leap days are independent of the host clock',()=>{
 const first=(s:string,base:string)=>plannedLines(s,'scope',base)?.rows[0].due_date;
 assert.equal(first('明天元旦','2026-12-31'),'2027-01-01');
 assert.equal(first('下周一交付','2027-01-03'),'2027-01-04');
 assert.equal(first('下周一交付','2027-01-04'),'2027-01-11');
 assert.equal(first('后天复盘','2028-02-27'),'2028-02-29');
 assert.equal(first('2028年2月29日续签',day),'2028-02-29');
 assert.equal(first('2027年2月29日续签',day),undefined);
 assert.equal(first('明天复盘','2026-13-31'),undefined);
 assert.equal(first('明天复盘','9999-12-31'),undefined);
 assert.equal(dateStamp('2026-12-17',day),'12/17 周四');
 assert.equal(dateStamp('2027-01-01',day),'2027/01/01 周五');
});
test('a mixed paste keeps source, owner and order, unmatched tasks have no inferred schedule',()=>{
 const batch=plannedLines('  明天跟进  \r\n\r\n补记\r下周一 09:15 交接\n每周四复盘','id',day)!;
 assert.equal(batch.matched,2);
 assert.deepEqual(batch.rows.map(x=>[x.title,x.due_date??null,x.time_hm??null]),[
  ['明天跟进','2026-12-16',null],['补记',null,null],
  ['下周一 09:15 交接','2026-12-21','09:15'],['每周四复盘',null,null]]);
 assert(batch.rows.every(x=>x.kind==='TASK'&&x.workspace_id==='id'));
 assert.equal(plannedLines('明天跟进\n  明天跟进','id',day),undefined);
 assert.equal(plannedLines(Array.from({length:8},(_,i)=>'明天记录'+i).join('\n'),'id',day)?.matched,8);
});
test('no inference from embedded references, dates in the past, repetition, intervals, invalid clocks or competing hints',()=>{
 const ignored=['','明天','今天 9:00','明天：','记下明天下午联系','周刊','下周末去看展','周五或周六拿样',
 '本周一补记','1月2日盘点','2025-12-31 稽核','2027-13-01 对单','2027-02-30 留档','12/25 备忘',
 '明天或后天聚餐','明天再看下周一的计划','今天到周三安排','周一至周五复盘','明天和星期六复盘',
 '每周一梳理','明天开始每周一回访','明天起每天记账','明天不去，改后天','明天改到下月开始',
 '明天 09:00-10:30 走访','明天 9:00 至 10:00 开会','明天 9:00:12 精确核对','明天25:00接货',
 '后天 09:3 开会','明天上午13点核对','明天下午十二点发货','今天下午三点八十分出发','明晚2点吃饭',
 '后天 3点半见','明天 9:00 PM 碰面','明天 8:30 UTC 讨论','明天 16:00 美东时间 送货','明天 24:00 值班',
 '明天晚上八点到九点见','明天一早九点送件','明天 9点30 回电','明天开会 10:30','明天 09:00 前后见',
 '明天 10:30+08:00 通话','明天 15:20，16:30 继续','明天\u0000清单','明天制表\t交接',
 '明天 09:00\u202e 拜访','明天准备'+'字'.repeat(237),'明天排班\n'+'字'.repeat(241),'明天排班\n'+'字'.repeat(2001),
 Array.from({length:9},(_,i)=>'明天记录'+i).join('\n')];
 for(const title of ignored)assert.equal(plannedLines(title,'local',day),undefined,title);
});

test('do not truncate an unsupported time or use one side of a range',()=>{
 for(const s of ['今天凌晨零点零五分复核','明天下午三点三分半出发','明天12:00:30拿件','明天18:00–19:00 试色',
  '明天8:30~九点','明天14:00Z 见面','明天 09:30 AM 对线','明日15点多回电','下周五上午10点左右联系',
  '明天、周日看样','下周一 14:30 到 16:30 验证','明天 9:00-11.30 试色','明天 下午 09:00 看展','明早上九点回电',
  '明天 10：00 和后天 12:00 复盘','明天9:00–周四','明天 9:30 / 晚上 9:30 看剧','明天起连续一周交接',
  '明天 9:05 欧中时间开会','明天 8:30（纽约）寄件','明天9:05 尝试，失败改周六','明天9:30 来不及就延到下周',
  '明日 13:10，改为 9：30 接人','明天 9:30—中午 提醒','明天12点送餐','明天 下午3:5开会','明天下午三点整半看展',
  '明天农历二十三看展','明天中午讨论','明天下月的安排','明日9:30或者11时联系',
  '2027-04-01T09:00:00+08:00交接','2027-01-01 00:01  GMT+08 打电话','明天 10:30东八区在线',
  '明天10:20（北京时间）当面','明天 10:30～11:00试机','明天 10:30 EST 办理','明天 9:00 p.m. 回去',
  '明天 09:30 与下星期二备货','明天 9:00 每两周开会','明天 9:00 每逢周五培训','明日 09:30 每隔三天复查']){
   assert.equal(plannedLines(s,'x',day),undefined,s);
 }
});
test('simple numeric task names, punctuation and titles terminating in English remain literal',()=>{
 for(const s of ['明天跟进 5 份样稿','明天寄出 SAMPLES','明天检查最新的灯光效果','明天交接样品 TEST','今天 08:10 审阅海报','明天上午9点，去一趟','后天约阿文','下周一复核第二组数据']){
   assert.equal(plannedLines(s,'x',day)?.rows[0].title,s,s);
 }
});

test('decline partial clocks, weekday lists, repeats and mixed date clauses without losing the title',()=>{
 const refused=[
  '明天下午一点到两点开会','明天 9:00 到 11 开会','明天起隔两天复查',
  '明天下午三点隔两个月复诊','周三 9:00 到 十七 培训','明天 9:00- 15 取货',
  '下周一 13:00或14:00 送货','明天9:30 和 11 开会','明天 20:00 截止到次日凌晨两点',
  '明天起隔 2 周归档','明天 每 3 天 复盘','周三下午两点半到四点半试乘',
  '明天上午10点 至下午2点复盘','明天10:30（UTC+00:00）开工','下周三 14:00 或 14:30 起程',
  '12月31日下午三点30分至五点离开',
  '明天下午三点差一刻开会','明天下午三点两分出发','明天 9:30（PM）碰面','明天 9:30 (p.m.)复核',
  '周一、三、五跑步','周六、日值班','周一三五聚餐','周一，二开会','周一到五营业','下周一和三打球',
  '明天起隔日复查','明天起天天跑步','明天起隔周复查','明天 9:00 和 11 点碰面','下周一 11:00 及下午一点',
  '明日 9:00 或 10 ： 30 选个时间','明天 9:00、 10 时培训','明天 9:00 - 11 点分组','明天下午三点半后再联系',
  '下周一 13:40±10分钟电话','明天 15:00 到 16 点测试','明天 3:00+0500 拜访','下周日 9:30-11 来公司',
  '明天 9:30 至 11:30 打印','今天早上九点过五分出发','今天凌晨三点一刻开工','明天 12:30以后寄出',
  '明天 9:30 时区待定','明天10:00 (CST) 核对','下周一、二、四开会','明日9点至10点开会',
  '周一、周二下午开会','今天、明天、后天买菜','星期二和四 10:00 走访','周一至五下午五点发货',
  '明天下午二点三十开会','明天 10:30:01 提交','明天 9:00PM开会','明天上午九点前交接',
  '明天 09:30 之后半小时取件','周二、四参加活动','周五 - 下周一看展','周一 ~ 周日出货',
  '明天 9:00开始，每小时巡检','明天定期整理','明天起逢周三开会','明天 10:30 每月1号再提醒'
 ];
 for(const s of refused){
  assert.equal(plannedLines(s,'x',day),undefined,s);
  const batch=plannedLines('明天回电\n'+s,'x',day)!;
  assert.equal(batch.matched,1,s);
  assert.deepEqual(batch.rows[1],{title:s,workspace_id:'x',kind:'TASK'},s);
 }
});

test('decline explicit time zones, separated letters, local clock labels and IANA names',()=>{
 for(const text of ['明天 09:00 (KST) 开会','明天 09:00 (P S T) 开会','明天 09:00 （ＫＳＴ）开会',
  '明天 09:00 Asia/Seoul 见面','明天 10:00 (NZDT) 核对','周一 10:30（P.S.T.）沟通',
  '明天 09:00 U T C +8 核对','明天 7:00 (Australia/Sydney) 回电','后天 09:00（北京時間）回访',
  '明天 09:00（-0500）开会','明天 09:00 (+0900) 开会','明天 09:00 −0500 开会','明天 09:00 （＋０９：００）核对',
  '明天 09:00（Z）核对','明天上午九点(−08) 交接','明天 09:00（–05 00）开会',
  '明天 9:00 (Pacific Time) call','明天 9:00 PST send outline','明天 9:00 America/New_York 试机']){
  assert.equal(plannedLines(text,'x',day),undefined,text);
  const mixed=plannedLines('后天看货\n'+text,'x',day)!;
  assert.equal(mixed.matched,1,text);
  assert.deepEqual(mixed.rows[1],{title:text,workspace_id:'x',kind:'TASK'},text);
 }
 for(const text of ['明天 09:00 call Alex','明天 09:00 test export','明天上午九点检查 CAD 图纸','后天 16:00 核对 CRM 数据']){
  assert.ok(plannedLines(text,'x',day)?.rows[0]?.time_hm,text);
 }
});
