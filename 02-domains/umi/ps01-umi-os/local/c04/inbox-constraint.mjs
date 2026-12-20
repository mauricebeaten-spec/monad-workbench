import contract from '../../../../../01-kernel/ssot-schemas/shared/contracts.json' with {type:'json'};

const clauses=contract.umi_task.oneOf.map(({properties:p})=>[p.source_domain.const,p.codename_summary.enum]);
const sqlString=s=>"'"+s.replaceAll("'","''")+"'";
const ident=s=>'"'+s.replaceAll('"','""')+'"';
function checkExpression(skipCommerce=false,skipUrgent=false){
  return clauses.map(([domain,summaries])=>{
    const labels=summaries.filter(label=>!(skipCommerce&&domain==='work'&&label==='复核合同')&&!(skipUrgent&&domain==='external'&&label==='紧急复核'));
    return '(source_domain = '+sqlString(domain)+' AND codename_summary IN ('+labels.map(sqlString).join(',')+'))';
  }).join(' OR ');
}

// Match the old predicate itself, independent of PostgreSQL's generated constraint name.
// PostgreSQL normalizes the four historical variants using the current server's parser.
export async function alignInboxConstraint(db){
  await db.query('BEGIN');
  try{
    await db.query("SET LOCAL lock_timeout='4s'");
    await db.query('SELECT pg_advisory_xact_lock(80604,1)');
    const identity=await db.query("SELECT domain FROM kernel_meta.domain_lock");
    if(identity.rows.length!==1||identity.rows[0].domain!=='umi')throw Error('C04_WRONG_INBOX');
    const specs=[checkExpression(),checkExpression(false,true),checkExpression(true,false),checkExpression(true,true)];
    const checks=specs.map((s,i)=>'CONSTRAINT variant'+i+' CHECK ('+s+')').join(',');
    await db.query('CREATE TEMP TABLE c04_summary_spec(source_domain text COLLATE "C",codename_summary text COLLATE "C",'+checks+') ON COMMIT DROP');
    const variants=(await db.query("SELECT pg_get_expr(conbin,conrelid) expr FROM pg_constraint WHERE conrelid='pg_temp.c04_summary_spec'::regclass AND contype='c' ORDER BY conname")).rows.map(r=>r.expr);
    const existing=(await db.query(`SELECT conname,convalidated,pg_get_expr(conbin,conrelid) expr FROM pg_constraint c
      WHERE c.conrelid='umi_core.umi_task'::regclass AND c.contype='c' AND
      (SELECT attnum FROM pg_attribute a WHERE a.attrelid=c.conrelid AND a.attname='codename_summary')=ANY(c.conkey)`)).rows;
    if(existing.length!==1||!variants.includes(existing[0].expr))throw Error('C04_UNKNOWN_SUMMARY_CONSTRAINT');
    const current=existing[0], name=ident(current.conname);
    let changed=false;
    if(current.expr!==variants[0]){
      await db.query('ALTER TABLE umi_core.umi_task ADD CONSTRAINT umi_c04_summary_next CHECK ('+specs[0]+') NOT VALID');
      await db.query('ALTER TABLE umi_core.umi_task VALIDATE CONSTRAINT umi_c04_summary_next');
      await db.query('ALTER TABLE umi_core.umi_task DROP CONSTRAINT '+name);
      await db.query('ALTER TABLE umi_core.umi_task RENAME CONSTRAINT umi_c04_summary_next TO '+name);
      changed=true;
    }else if(!current.convalidated){
      await db.query('ALTER TABLE umi_core.umi_task VALIDATE CONSTRAINT '+name);changed=true;
    }
    await db.query('COMMIT');return {changed};
  }catch(error){await db.query('ROLLBACK').catch(()=>{});throw error;}
}
