import type {BinaryLike} from 'node:crypto';

export const projectRoot:string;
export function sha256(bytes:BinaryLike):string;
export function canonicalPath(value:unknown,base?:string):string|null;
export function assertEvidenceWrite<T>(value:T,base?:string):T;
export function evidenceRoot():string;
export function evidencePath(relative?:string):string;
export function assertEvidenceAncestor(name:string,value:unknown):void;
export function installEvidenceWriteGuard():void;
export function enableEvidenceProtection():void;

interface InventoryEntry {path:string;size:number;sha256:string}
interface EvidenceArchive {created_at:string;root:string;run:string;files:InventoryEntry[]}
export function acceptedInventory(root?:string):InventoryEntry[];
export function archiveAccepted(label?:string,root?:string):EvidenceArchive;
export function compareAccepted(before:EvidenceArchive):{
  status:'FAIL'|'PASS';
  before_manifest:string;
  before_bytes_directory:string;
  file_count:number;
  changed:string[];
  after_copies:{original_path:string;copy:string;sha256:string}[];
  meaning:string;
};
