import { NextRequest, NextResponse } from 'next/server'
import { requireAgent } from '@/lib/auth'
import { getMedia } from '@/lib/media-cache'
import { validateOggOpus } from '@/lib/audio/validate-ogg-opus'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { ATTACHMENT_TYPES, UPLOAD_BUCKET, attachmentType, maxBytesFor } from '@/lib/media-upload'

export async function GET(request:NextRequest){
 const auth=await requireAgent();if(auth.error)return auth.error
 const mediaId=new URL(request.url).searchParams.get('mediaId');if(!mediaId)return NextResponse.json({error:'Media is unavailable.'},{status:404})
 try{const media=await getMedia(mediaId);if(!media)return NextResponse.json({error:'Media is unavailable.'},{status:404});const bytes=media.bytes;const type=media.type||'application/octet-stream';const base={'Content-Type':type,'Cache-Control':'private, max-age=604800, immutable','Accept-Ranges':'bytes'}
 // Safari (iPhone/iPad) only learns an audio file's length, and so can only move the playback cursor, when the server answers byte-range requests.
 const range=/^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range')??'');if(range&&bytes.length){const total=bytes.length;let start=range[1]?Number(range[1]):Math.max(0,total-Number(range[2]||0));let end=range[1]&&range[2]?Math.min(Number(range[2]),total-1):total-1;if(!range[1])end=total-1;if(start>=total||start>end)return new NextResponse(null,{status:416,headers:{...base,'Content-Range':`bytes */${total}`}});return new NextResponse(bytes.slice(start,end+1),{status:206,headers:{...base,'Content-Range':`bytes ${start}-${end}/${total}`,'Content-Length':String(end-start+1)}})}
 return new NextResponse(bytes,{headers:{...base,'Content-Length':String(bytes.length)}})}catch(error){console.error('[media] download failed',error);return NextResponse.json({error:'Media is unavailable.'},{status:502})}
}

// A big attachment the browser already put in storage (see /api/media/upload-url): send it on to WhatsApp.
async function uploadFromStorage(request:NextRequest){
 const body=await request.json().catch(()=>null);const path=typeof body?.storagePath==='string'?body.storagePath:''
 if(!/^outgoing\/[0-9a-f-]{36}\/[^/]+$/.test(path))return NextResponse.json({error:'Upload not found.'},{status:400})
 const bucket=createServerSupabaseClient().storage.from(UPLOAD_BUCKET)
 try{const {data,error}=await bucket.download(path);if(error||!data)return NextResponse.json({error:'The uploaded file could not be found. Please attach it again.'},{status:404})
  const name=typeof body?.name==='string'&&body.name?body.name.slice(0,180):path.split('/').pop()!
  return await sendToMeta(new File([data],name,{type:attachmentType(name,typeof body?.type==='string'?body.type:data.type)}))
 }finally{await bucket.remove([path]).catch(()=>{})}
}
async function sendToMeta(file:File){
const mime=attachmentType(file.name,file.type);
if(!ATTACHMENT_TYPES.has(mime))return NextResponse.json({error:'Only images and documents (PDF, Word, Excel, PowerPoint, text) are supported.'},{status:415});
if(file.size>maxBytesFor(mime))return NextResponse.json({error:`This file is too big: WhatsApp allows up to ${Math.round(maxBytesFor(mime)/1024/1024)} MB for ${mime.startsWith('image/')?'images':'documents'}.`},{status:413});
const token=process.env.WHATSAPP_ACCESS_TOKEN;const numberId=process.env.WHATSAPP_PHONE_NUMBER_ID;
if(!token||!numberId)return NextResponse.json({error:'WhatsApp media upload is not configured.'},{status:503});
const upload=file.type===mime?file:new File([file],file.name,{type:mime});
const payload=new FormData();payload.append('messaging_product','whatsapp');payload.append('file',upload,upload.name);
const graph=process.env.META_GRAPH_VERSION??'v23.0';
const response=await fetch(`https://graph.facebook.com/${graph}/${numberId}/media`,{method:'POST',headers:{Authorization:`Bearer ${token}`},body:payload});
const result=await response.json().catch(()=>null);
if(!response.ok||!result?.id)return NextResponse.json({error:result?.error?.message||'Meta rejected the media upload.'},{status:502});
return NextResponse.json({mediaId:result.id,name:file.name,type:mime,url:`/api/media?mediaId=${encodeURIComponent(result.id)}`})
}

export async function POST(request:NextRequest){
 const auth=await requireAgent();if(auth.error)return auth.error
 try{if((request.headers.get('content-type')||'').includes('application/json'))return await uploadFromStorage(request)
 const formData=await request.formData();const file=formData.get('file');if(!(file instanceof File)||file.size>50*1024*1024)return NextResponse.json({error:'A file up to 50 MB is required.'},{status:400});if(['audio/ogg','audio/opus','audio/mpeg','audio/mp4','audio/aac'].includes(file.type.split(';')[0])){const token=process.env.WHATSAPP_ACCESS_TOKEN;const numberId=process.env.WHATSAPP_PHONE_NUMBER_ID;if(!token||!numberId)return NextResponse.json({error:'WhatsApp audio upload is not configured.'},{status:503});const bytes=new Uint8Array(await file.slice(0,64).arrayBuffer());const header=Array.from(bytes.slice(0,16)).map(byte=>byte.toString(16).padStart(2,'0')).join('');const isOgg=bytes.length>=4&&String.fromCharCode(...bytes.slice(0,4))==='OggS';const isMp4=bytes.length>=8&&String.fromCharCode(...bytes.slice(4,8))==='ftyp';const isMp3=bytes.length>=3&&(String.fromCharCode(...bytes.slice(0,3))==='ID3'||(bytes[0]===255&&(bytes[1]&224)===224));const claimed=file.type.split(';')[0];const valid=claimed==='audio/ogg'?(isOgg&&bytes.length>=47&&String.fromCharCode(...bytes.slice(28,36))==='OpusHead'):claimed==='audio/mp4'?isMp4:claimed==='audio/mpeg'?isMp3:claimed==='audio/aac'||claimed==='audio/opus'?true:false;console.info('[media] audio upload inspection',{mimeType:file.type,fileNameExtension:file.name.split('.').pop(),size:file.size,container:isOgg?'ogg':isMp4?'mp4':isMp3?'mp3':'unknown',opusHead:bytes.length>=36?String.fromCharCode(...bytes.slice(28,36))==='OpusHead':false,header:header.slice(0,16)});if(!valid||file.size<128)return NextResponse.json({error:'Recording audio container does not match its declared format, or the recording is empty. Please try again.'},{status:415});if(claimed==='audio/ogg'){const wholeFile=new Uint8Array(await file.arrayBuffer());const check=validateOggOpus(wholeFile);console.info('[media] Ogg Opus integrity',{valid:check.valid,reason:check.reason,size:wholeFile.byteLength,durationSeconds:check.durationSeconds??null,pages:check.pages??null,audioPackets:check.audioPackets??null});if(!check.valid)return NextResponse.json({error:`Voice recording validation failed: ${check.reason} Please record again.`},{status:415})}const payload=new FormData();payload.append('messaging_product','whatsapp');const uploadFile=claimed==='audio/ogg'?new File([await file.arrayBuffer()],file.name,{type:'audio/ogg'}):file;payload.append('file',uploadFile,uploadFile.name);const graph=process.env.META_GRAPH_VERSION??'v23.0';const response=await fetch(`https://graph.facebook.com/${graph}/${numberId}/media`,{method:'POST',headers:{Authorization:`Bearer ${token}`},body:payload});const data=await response.json().catch(()=>null);if(!response.ok||!data?.id)return NextResponse.json({error:data?.error?.message||'Meta rejected audio upload.'},{status:502});const check=await fetch(`https://graph.facebook.com/${graph}/${encodeURIComponent(data.id)}`,{headers:{Authorization:`Bearer ${token}`},cache:'no-store'});const meta=await check.json().catch(()=>null);console.info('[media] Meta stored audio metadata',{mediaId:data.id,metadataHttpStatus:check.status,mimeType:meta?.mime_type??null,fileSize:meta?.file_size??null,sha256Present:Boolean(meta?.sha256),metadataError:meta?.error?{code:meta.error.code,message:meta.error.message}:null});return NextResponse.json({mediaId:data.id,name:file.name,type:file.type})}if(formData.get('purpose')==='template-header'){const mime=file.type.split(';')[0];if(!['image/jpeg','image/png','image/webp','application/pdf'].includes(mime))return NextResponse.json({error:'Template headers support JPEG, PNG, WebP, or PDF.'},{status:415});const token=process.env.WHATSAPP_ACCESS_TOKEN;const numberId=process.env.WHATSAPP_PHONE_NUMBER_ID;if(!token||!numberId)return NextResponse.json({error:'WhatsApp media upload is not configured.'},{status:503});const payload=new FormData();payload.append('messaging_product','whatsapp');payload.append('file',file,file.name);const graph=process.env.META_GRAPH_VERSION??'v23.0';const response=await fetch(`https://graph.facebook.com/${graph}/${numberId}/media`,{method:'POST',headers:{Authorization:`Bearer ${token}`},body:payload});const result=await response.json().catch(()=>null);if(!response.ok||!result?.id)return NextResponse.json({error:result?.error?.message||'Meta rejected the template media upload.'},{status:502});return NextResponse.json({mediaId:result.id,name:file.name,type:mime})}if(file.type.split(';')[0].startsWith('audio/'))return NextResponse.json({error:'This recording format is not supported by WhatsApp. Please record using a browser that supports MP4/AAC or Ogg/Opus.'},{status:415});
return await sendToMeta(file)
}catch(error){console.error('[media] upload failed',error);return NextResponse.json({error:error instanceof Error?error.message:'Media upload failed.'},{status:500})}
}
