import {spawn} from 'node:child_process';
import {join} from 'node:path';

function wavSeconds(bytes) {
  if (bytes.length < 44 || bytes.toString('ascii',0,4) !== 'RIFF' ||
      bytes.toString('ascii',8,12) !== 'WAVE' || bytes.readUInt32LE(4) + 8 !== bytes.length) return null;
  let alignment = 0, sampleRate = 0, dataLength;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii',offset,offset+4);
    const size = bytes.readUInt32LE(offset+4), start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > bytes.length) return null;
    if (id === 'fmt ') {
      if (size < 16 || alignment) return null;
      const format = bytes.readUInt16LE(start), channels = bytes.readUInt16LE(start+2);
      sampleRate = bytes.readUInt32LE(start+4);
      const bits = bytes.readUInt16LE(start+14);
      alignment = bytes.readUInt16LE(start+12);
      if (![1,3].includes(format) || !channels || !sampleRate || ![8,16,24,32,64].includes(bits) ||
          alignment !== channels * bits / 8 || bytes.readUInt32LE(start+8) !== sampleRate*alignment) return null;
    } else if (id === 'data') {
      if (dataLength !== undefined) return null;
      dataLength = size;
    }
  }
  if (offset !== bytes.length || !dataLength || !alignment || dataLength % alignment) return null;
  return dataLength / alignment / sampleRate;
}

// Decode from the uploaded bytes only. Explicit demuxers and pipe-only input prevent
// a file masquerading as audio from opening playlists, network URLs or local files.
const demuxers = {webm:'matroska',mp4:'mov',m4a:'mov',mp3:'mp3',ogg:'ogg',flac:'flac',aac:'aac',wav:'wav'};
function decodedSeconds(program, format, bytes) {
  return new Promise(resolve => {
    const child = spawn(program,['-hide_banner','-nostdin','-v','error','-xerror','-max_alloc','33554432',
      '-protocol_whitelist','pipe','-f',format,'-threads','1','-i','pipe:0','-map','0:a:0',
      '-af','asetpts=N/SR/TB','-threads','1','-progress','pipe:1','-nostats','-f','null','-'],
    {windowsHide:true,stdio:['pipe','pipe','ignore']});
    let tail = '';
    const timer = setTimeout(()=>child.kill('SIGKILL'),10000);
    child.stdout.setEncoding('utf8').on('data',chunk=>{ tail = (tail+chunk).slice(-8192); });
    child.stdin.on('error',()=>{});
    child.on('error',error=>{ clearTimeout(timer); resolve({missing:error.code==='ENOENT'}); });
    child.on('close',code=>{
      clearTimeout(timer);
      const last = [...tail.matchAll(/^out_time_us=(\d+)\s*$/gm)].at(-1);
      const seconds = Number(last?.[1]) / 1e6;
      resolve({seconds:code === 0 && /progress=end\s*$/.test(tail) && seconds > 0 ? seconds : null});
    });
    child.stdin.end(bytes);
  });
}

export function providerAudioDuration(data) {
  for (const value of [data?.usage?.seconds,data?.usage?.duration,data?.duration]) {
    if (Number.isFinite(value) && value > 0) return {seconds:value,source:'provider'};
  }
  return null;
}

export async function measureUpload(media) {
  if (!media || !Object.hasOwn(demuxers,media.ext)) return null;
  if (media.ext === 'wav') {
    const seconds = wavSeconds(media.bytes);
    if (seconds) return {seconds,source:'wav_frames'};
  }
  const programs = [process.env.MONAD_FFMPEG,'ffmpeg'];
  // Krita on Windows also ships a local FFmpeg; many workstations have no PATH entry.
  if (process.platform === 'win32' && process.env.ProgramFiles)
    programs.push(join(process.env.ProgramFiles,'Krita (x64)','bin','ffmpeg.exe'));
  for (const program of new Set(programs.filter(Boolean))) {
    const result = await decodedSeconds(program,demuxers[media.ext],media.bytes);
    if (!result.missing) return result.seconds ? {seconds:result.seconds,source:'decoded_audio'} : null;
  }
  return null;
}
