/** Manual professional workflows. Amounts travel as decimal strings. */
export const professionalKinds = ['CONTRACT_VERSION','OBLIGATION','FINANCE_ITEM','CAPITAL_MILESTONE','LEGAL_ENTRY','CAPITAL_PARTICIPANT','CAPITAL_MATERIAL_REQUEST','CAPITAL_CONDITION','CAPITAL_ISSUE','CAPITAL_DECISION'] as const;
export type ProfessionalKind = typeof professionalKinds[number];
export const contractStates = ['DRAFT','UNDER_REVIEW','PENDING_SIGNATURE','SIGNED','SUPERSEDED','VOID'] as const;
export const paymentStates = ['REQUEST_PREPARED','SUBMITTED_FOR_APPROVAL','APPROVED','BANK_PAID','COUNTERPARTY_CONFIRMED','REJECTED','CANCELLED'] as const;
export const receiptStates = ['EXPECTED','RECEIVED','CONFIRMED_RECONCILED','CANCELLED'] as const;
export const sharingStates = ['INTERNAL','APPROVED_FOR_SHARING','SHARED','REVOKED'] as const;
export const financeKinds = ['MATERIAL_COLLECTION','AMOUNT_CHECK','REPORT_DELIVERY','BUDGET_VARIANCE','INVOICE','PAYMENT','RECEIPT','OTHER'] as const;
export const professionalFields:Record<ProfessionalKind,readonly string[]> = {
 CONTRACT_VERSION:['contract_record_id','version_label','source_location_text','effective_date','signed_date','supersedes_version_id','notes'],
 OBLIGATION:['contract_version_id','source_page_or_clause','trigger_condition','calculation_method','candidate_date','timezone','linked_task_id'],
 FINANCE_ITEM:['finance_kind','accounting_period','responsible_user_id','amount_numeric','currency_code','source_label','source_version','linked_task_id','notes'],
 CAPITAL_MILESTONE:['project_id','stage','due_date','due_local','timezone','status','key_condition','decision_needed','decision_question','linked_task_id'],
 LEGAL_ENTRY:['project_id','entry_kind','occurred_date','source_label','source_record_id','notes'],
 CAPITAL_PARTICIPANT:['project_id','role_text','notes'],
 CAPITAL_MATERIAL_REQUEST:['project_id','requested_from','requested_at','due_date','status','source_version','source_location_text','linked_task_id'],
 CAPITAL_CONDITION:['project_id','condition_text','source_label','owner_label'],
 CAPITAL_ISSUE:['project_id','owner_label','status','next_step'],
 CAPITAL_DECISION:['project_id','question','options_text','decision','source_note']
};
/** All commands require base_version. actor/timestamps always come from server. */
export const professionalCommandFields = {
 'project-kind':['project_kind'],
 'boss-decision':['needs_decision','decision_question'],
 'contract-status':['status','reason','replacement_version_id','explicit_confirmation','signed_date'],
 'confirm-deadline':['confirmed_date','confirmed_local','timezone','source_page_or_clause','trigger_condition','calculation_method','confirmation_note'],
 'revise-deadline':['confirmed_date','confirmed_local','timezone','source_page_or_clause','trigger_condition','calculation_method','confirmation_note','reason','basis'],
 'deadline-not-applicable':['reason'],
 'verify-deadline-task':[],
 'finance-status':['workflow_status','reason','source_label','source_version'],
 'finance-verification':['verification_status','reason'],
 'condition-confirm':['confirmed','source_label','reason'],
 'sharing-status':['sharing_status','note']
} as const;
