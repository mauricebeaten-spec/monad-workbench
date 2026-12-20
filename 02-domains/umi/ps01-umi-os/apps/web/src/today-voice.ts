export type VoiceClip={audio:string;seconds:number;key:string};
type Recorder={ready:Promise<void>;finish:()=>Promise<VoiceClip>;dispose:()=>void};

function encode(samples:Float32Array[],length:number,rate:number):VoiceClip {
    const count=Math.min(45*16000,Math.floor(length*16000/rate));
    if(count<6400)throw Error('VOICE_AUDIO_TOO_SHORT');
    const source=new Float32Array(length);
    let pos=0;
    for(const chunk of samples){source.set(chunk,pos);pos+=chunk.length;}
    const bytes=new Uint8Array(44+count*2),view=new DataView(bytes.buffer);
    const tag=(offset:number,text:string)=>bytes.set(new TextEncoder().encode(text),offset);
    tag(0,'RIFF');view.setUint32(4,bytes.length-8,true);tag(8,'WAVE');tag(12,'fmt ');
    view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
    view.setUint32(24,16000,true);view.setUint32(28,32000,true);
    view.setUint16(32,2,true);view.setUint16(34,16,true);tag(36,'data');view.setUint32(40,count*2,true);
    // Average each interval in the input clock, including fractional endpoint samples.
    const ratio=rate/16000;
    let maxAbs=0,frameEnergy=0,activeFrames=0;
    for(let i=0;i<count;i++){
        const left=i*ratio,right=Math.min(length,(i+1)*ratio);
        let sum=0;
        for(let j=Math.floor(left);j<right;j++)
            sum+=source[j]*(Math.min(j+1,right)-Math.max(j,left));
        const m=Math.max(-1,Math.min(1,sum/(right-left)));
        const sample=Math.round(m*(m<0?32768:32767));
        view.setInt16(44+i*2,sample,true);
        maxAbs=Math.max(maxAbs,Math.abs(sample));
        frameEnergy+=sample*sample;
        if((i+1)%320===0){
            if(frameEnergy>=320*140**2)activeFrames++;
            frameEnergy=0;
        }
    }
    if(maxAbs<380||activeFrames<3)throw Error('VOICE_AUDIO_SILENT');
    const pieces:string[]=[];
    for(let start=0;start<bytes.length;start+=8192)pieces.push(String.fromCharCode(...bytes.subarray(start,start+8192)));
    return {audio:btoa(pieces.join('')),seconds:count/16000,key:crypto.randomUUID()};
}

type VoiceOptions={
    deviceId:string;
    onLevel:(peak:number,silent:boolean)=>void;
    onDefault:()=>void;
    onLimit:()=>void;
    onInterrupted:()=>void;
};

export async function microphones():Promise<MediaDeviceInfo[]>{
    const all=await navigator.mediaDevices.enumerateDevices();
    // Chrome also advertises aliases for the system and communications defaults.
    return all.filter(d=>d.kind==='audioinput'&&d.deviceId&&d.deviceId!=='default'&&d.deviceId!=='communications');
}

export function recordVoice(options:VoiceOptions):Recorder{
    const Audio=window.AudioContext||(window as Window&{webkitAudioContext?:typeof AudioContext}).webkitAudioContext;
    if(!Audio||!navigator.mediaDevices?.getUserMedia)throw Error('VOICE_UNSUPPORTED');
    const context=new Audio();
    let stream:MediaStream|undefined,input:MediaStreamAudioSourceNode|undefined,analyser:AnalyserNode|undefined;
    let recorder:MediaRecorder|undefined,processor:ScriptProcessorNode|undefined;
    let closed=false,openingTimer=0,limitTimer=0,meterTimer=0,total=0;
    const chunks:Blob[]=[],frames:Float32Array[]=[];
    function stopCapture(){
        closed=true;
        window.clearTimeout(openingTimer);window.clearTimeout(limitTimer);window.clearInterval(meterTimer);
        // Releasing the tracks must not depend on MediaRecorder delivering a stop event.
        try{if(recorder&&recorder.state!=='inactive')recorder.stop();}catch{/* The track release below is unconditional. */}
        stream?.getTracks().forEach(track=>{track.onended=null;track.stop();});
        if(processor)processor.onaudioprocess=null;
        input?.disconnect();analyser?.disconnect();processor?.disconnect();
        if(context.state!=='closed')void context.close().catch(()=>{});
    }
    function dispose(){
        if(recorder){recorder.ondataavailable=null;recorder.onerror=null;}
        if(!closed)stopCapture();
        frames.length=0;chunks.length=0;
    }
    async function getInput(){
        const settings:MediaTrackConstraints={channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true};
        const get=(id?:string)=>navigator.mediaDevices.getUserMedia({audio:id?{...settings,deviceId:{exact:id}}:settings});
        if(!options.deviceId)return get();
        try{return await get(options.deviceId);}
        catch(error){
            if(closed||!(error instanceof DOMException)||!['OverconstrainedError','NotFoundError'].includes(error.name))throw error;
            options.onDefault();
            throw Error('VOICE_DEVICE_GONE');
        }
    }
    async function open(){
        try{
            // Permission or the audio context can stall independently. A late stream is always stopped.
            openingTimer=window.setTimeout(()=>{if(!closed){dispose();options.onInterrupted();}},12000);
            const resumed=context.resume();
            await Promise.all([resumed,getInput().then(media=>{
                if(closed){media.getTracks().forEach(t=>t.stop());return;}
                stream=media;
                limitTimer=window.setTimeout(options.onLimit,45000);
            })]);
            if(closed||!stream)return;
            window.clearTimeout(openingTimer);
            input=context.createMediaStreamSource(stream);
            analyser=context.createAnalyser();analyser.fftSize=2048;
            input.connect(analyser);
            const sample=new Float32Array(analyser.fftSize);
            let lastSignal=performance.now();
            meterTimer=window.setInterval(()=>{
                analyser!.getFloatTimeDomainData(sample);
                let peak=0;
                for(const n of sample)peak=Math.max(peak,Math.abs(n));
                const now=performance.now();
                if(peak>=0.012)lastSignal=now;
                options.onLevel(peak,now-lastSignal>=2000);
            },80);
            for(const track of stream.getAudioTracks())track.onended=options.onInterrupted;
            if(typeof MediaRecorder!=='undefined'){
                const mimeType=['audio/webm;codecs=opus','audio/webm','audio/mp4'].find(t=>MediaRecorder.isTypeSupported(t));
                recorder=mimeType?new MediaRecorder(stream,{mimeType}):new MediaRecorder(stream);
                recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
                recorder.onerror=options.onInterrupted;
                recorder.start();
            }else{
                // Legacy fallback only. The processor emits silence and never monitors the microphone.
                processor=context.createScriptProcessor(2048,1,1);
                processor.onaudioprocess=event=>{
                    const data=event.inputBuffer.getChannelData(0);
                    const n=Math.min(data.length,Math.round(45*context.sampleRate)-total);
                    if(n>0){frames.push(data.slice(0,n));total+=n;}
                };
                input.connect(processor);processor.connect(context.destination);
            }
        }catch(error){dispose();throw error;}
    }
    async function finish():Promise<VoiceClip>{
        const current=recorder;
        if(closed)throw Error('VOICE_AUDIO_INVALID');
        try{
            if(!current){
                stopCapture();
                return encode(frames,total,context.sampleRate);
            }
            let timer=0;
            const stopped=new Promise<void>((resolve,reject)=>{
                timer=window.setTimeout(()=>reject(Error('VOICE_AUDIO_INVALID')),4000);
                current.onstop=()=>resolve();
                current.onerror=()=>reject(Error('VOICE_AUDIO_INVALID'));
            });
            stopCapture();
            try{await stopped;}finally{window.clearTimeout(timer);current.onstop=null;}
            const blob=new Blob(chunks,{type:current.mimeType});
            if(!blob.size)throw Error('VOICE_AUDIO_TOO_SHORT');
            const decoder=new Audio();
            let decoded:AudioBuffer;
            try{decoded=await decoder.decodeAudioData(await blob.arrayBuffer());}
            finally{await decoder.close();}
            let mono=decoded.getChannelData(0);
            if(decoded.numberOfChannels>1){
                mono=new Float32Array(decoded.length);
                for(let ch=0;ch<decoded.numberOfChannels;ch++){
                    const channel=decoded.getChannelData(ch);
                    for(let i=0;i<mono.length;i++)mono[i]+=channel[i]/decoded.numberOfChannels;
                }
            }
            return encode([mono],mono.length,decoded.sampleRate);
        }finally{dispose();}
    }
    return {ready:open(),finish,dispose};
}

export function voiceMessage(error:unknown):string{
    const e=error as {name?:string;message?:string};
    switch(e?.message){
        case 'VOICE_DEVICE_GONE':return '已选麦克风不可用，本次未录音。再按一次将使用系统麦克风。';
        case 'VOICE_AUDIO_TOO_SHORT':return '录音太短，请至少说半秒钟。';
        case 'VOICE_AUDIO_SILENT':return '未检测到清晰说话声（当前麦克风输入接近静音），请检查系统麦克风静音开关或切换麦克风设备。';
        case 'VOICE_TRANSCRIPT_EMPTY':return '未识别到清晰语音，请靠近麦克风重说或直接输入文字。';
        case 'VOICE_AUDIO_INVALID':return '录音格式有误，请重新录音或直接输入文字。';
        case 'VOICE_ALREADY_SUBMITTED':return '这段录音已提交，请重新录音或直接输入文字。';
        case 'VOICE_UNSUPPORTED':return '当前浏览器不支持录音，可直接输入或使用输入法听写。';
        case 'AI_DAILY_LIMIT':return '今天的BASE-01（OpenAI / Gemini）调用次数已用完，可直接输入待办。';
        case 'AI_TIMEOUT':return 'BASE-01（OpenAI / Gemini）响应超时，请稍后再录或直接输入文字。';
    }
    switch(e?.name){
        case 'NotAllowedError':case 'SecurityError':return '未获得麦克风权限，可在浏览器中允许录音，或直接输入文字。';
        case 'NotFoundError':case 'NotReadableError':return '麦克风不可用，请检查设备或直接输入文字。';
        default:return '语音未完成，请重新录音或直接输入文字。';
    }
}
