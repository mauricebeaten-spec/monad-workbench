// Only the controlled TEST_ONLY host installs this existing-IPC admission hook.
// No capacity ledger or business state is defined here.
type Control={attempt:string;check:()=>void;effect:<T>(label:string,fn:()=>T|Promise<T>)=>Promise<T>};
let control:Control|undefined;
export function installAttemptAdmission(value:Control){
 if(control||value.attempt!==process.env.MWB_TEST_ATTEMPT_ID)throw Error('ATTEMPT_INSTALL_MISMATCH');control=value;
}
export function checkAttempt(){
 if(process.env.MWB_TEST_ATTEMPT_ID&&!control)throw Error('ATTEMPT_ADMISSION_NOT_INSTALLED');control?.check();
}
export function attemptEffect<T>(label:string,fn:()=>T|Promise<T>):Promise<T>{
 checkAttempt();return control?control.effect(label,fn):Promise.resolve().then(fn);
}
