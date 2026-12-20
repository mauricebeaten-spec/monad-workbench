import {createHmac,timingSafeEqual} from 'node:crypto';
export type DownloadGrant = {actor:string; session:string; epoch:number; attachment:string};
export const downloadTtlSeconds=60;
export function signDownload(secret:string,grant:DownloadGrant,expires:string):string{
    return createHmac('sha256',secret)
        .update(JSON.stringify(['document-download-v2',grant.actor,grant.session,grant.epoch,grant.attachment,expires])).digest('hex');
}
export function validDownload(secret:string,grant:DownloadGrant,expires:string,signature:string,nowSeconds:number):boolean{
    const remaining=Number(expires)-nowSeconds;
    if(!/^\d{10}$/.test(expires)||remaining<=0||remaining>downloadTtlSeconds||!/^[a-f0-9]{64}$/.test(signature))return false;
    return timingSafeEqual(Buffer.from(signDownload(secret,grant,expires),'hex'),Buffer.from(signature,'hex'));
}
