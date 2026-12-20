export const dailyNavigation=[
 ['/today','今日','sun'],
 ['/tasks','任务','check'],
 ['/waiting','等待','clock'],
 ['/projects','项目','folder'],
 ['/notes','备忘','note'],
 ['/sync','提醒','clock'],
 ['/knowledge','知识与学习','book'],
 ['/umi','总控台','grid']
] as const;

export type UmiCommand =
  | {kind:'persona'; persona:'steward'|'red'|'negotiator'|'coach'}
  | {kind:'module'; view:'crm'|'mirror'|'dialogue'|'ledger'}
  | {kind:'task'; deepLink:string};

export type PaletteCommand = UmiCommand | {kind:'page';path:(typeof dailyNavigation)[number][0]}
  | {kind:'station'; id:'work'|'ops'|'external'; label:string};
