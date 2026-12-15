import http from 'node:http';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { Media } from './lib/media.mjs';

const demo = process.argv.includes('--demo');
const localUI = demo || process.argv.includes('--local-ui');
const port = Number(process.env.PORT || 9080);
const host = localUI ? '127.0.0.1' : (process.env.BIND || '127.0.0.1');
const origin = new URL(localUI ? 'http://127.0.0.1:'+port : process.env.PUBLIC_ORIGIN);
if (!['http:','https:'].includes(origin.protocol) || origin.href !== origin.origin+'/')
    throw new Error('PUBLIC_ORIGIN must be an HTTP(S) origin');
const token = process.env.GATEWAY_TOKEN || '';
if (!demo && Buffer.byteLength(token) < 32) throw new Error('Set GATEWAY_TOKEN (at least 32 bytes)');
const device = demo ? 'front' : process.env.CAMERA_NAME || 'front';
const channel = demo ? 1 : Number(process.env.ISUP_CHANNEL || 1);
const suffix = demo ? '01' : (process.env.ISUP_STREAM || 'main') === 'sub' ? '02' : '01';
if (!/^[a-zA-Z0-9_-]{1,48}$/.test(device) || !Number.isInteger(channel) || channel < 1 || channel > 65535)
    throw new Error('Invalid camera name or channel');
if (!demo && (!isIPv4(process.env.ISUP_PUBLIC_IP || '') || !process.env.ISUP_DEVICE_ID || !process.env.ISUP_KEY))
    throw new Error('Set ISUP_PUBLIC_IP, ISUP_DEVICE_ID and ISUP_KEY');

const base = '/cameras/'+device+'/';
const video = base+channel+suffix;
const talk = base+channel+'/talk';
const media = new Media(demo);
const signingKey = randomBytes(32);
const fingerprint = value => createHash('sha256').update(value).digest();
const expected = fingerprint('Bearer '+token);
const signature = expiry => createHmac('sha256', signingKey).update(video+'|'+expiry).digest('hex');
const assets = new Map([['/', 'index.html'], ['/demo.mjs','demo.mjs'], ['/intercom.mjs','intercom.mjs'], ['/pcm-capture.js','pcm-capture.js']]);
const sockets = new WebSocketServer({noServer:true, maxPayload:640, perMessageDeflate:false});
let session = null;

function finish(s) {
    if (!s || session !== s) return;
    session = null;
    clearTimeout(s.timer);
    media.end();
    s.socket?.close(1000, 'Session ended');
}
media.on('offline', () => finish(session));
media.on('talkError', generation => { if (media.generation === generation) finish(session); });
media.on('audio', data => {
    const socket = session?.socket;
    if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 32000) socket.send(data);
});

function respond(res,status,data) {
    res.writeHead(status, {'Content-Type':'application/json'});
    res.end(data ? JSON.stringify(data) : undefined);
}

const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    try {
        if (localUI && req.headers.host !== origin.host) return respond(res,403);
        const url = new URL(req.url, origin);
        const path = url.pathname;
        if (localUI && req.method === 'GET' && path === '/ui/config')
            return respond(res,200,{demo,base,stream:channel+suffix,channel});
        if (localUI && req.method === 'GET' && assets.has(path)) {
            const file = assets.get(path);
            const body = await readFile(new URL('./web/'+file, import.meta.url));
            res.setHeader('Content-Type',file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript');
            return res.end(body);
        }
        if (path === '/media/live' && req.method === 'GET') {
            const expiry = url.searchParams.get('expires') || '';
            if (!/^\d{13}$/.test(expiry) || Number(expiry) <= Date.now() ||
                !timingSafeEqual(fingerprint(signature(expiry)), fingerprint(url.searchParams.get('sig') || '')))
                return respond(res,403);
            const first = media.currentFrame();
            if (!first) return respond(res,503);
            if (media.listenerCount('frame') >= 32) return respond(res,429);
            res.writeHead(200, {'Content-Type':'multipart/x-mixed-replace; boundary=picture'});
            const send = jpeg => {
                if (res.writableNeedDrain) return;
                res.write('--picture\r\nContent-Type: image/jpeg\r\nContent-Length: '+jpeg.length+'\r\n\r\n');
                res.write(jpeg);
                res.write('\r\n');
            };
            send(first);
            const end = () => res.end();
            const timer = setTimeout(end, Number(expiry)-Date.now());
            media.on('frame',send).once('offline',end);
            res.on('close',() => { clearTimeout(timer); media.off('frame',send).off('offline',end); });
            return;
        }
        const localDemo = localUI && req.headers['x-local-demo'] === '1' &&
            (!req.headers.origin || req.headers.origin === origin.origin);
        if (!localDemo && (!token || !timingSafeEqual(fingerprint(req.headers.authorization || ''),expected)))
            return respond(res,401);
        if (req.method === 'GET' && path === video+'/playback') {
            if (!media.currentFrame()) return respond(res,503,{error:'Video unavailable'});
            const expiry = Date.now()+300000;
            return respond(res,200,{playback_url:origin.origin+'/media/live?expires='+expiry+'&sig='+signature(expiry)});
        }
        if (req.method === 'GET' && path === video+'/frame') {
            const frame = media.currentFrame();
            if (!frame) return respond(res,503,{error:'Video unavailable'});
            res.setHeader('Content-Type','image/jpeg');
            return res.end(frame);
        }
        if (req.method === 'POST' && path === talk) {
            if (session) return respond(res,409,{error:'Talk channel busy'});
            const s = session = {id:randomBytes(20).toString('hex'), ticket:randomBytes(32).toString('hex')};
            try {
                await media.open();
                if (session !== s) throw new Error('Disconnected');
            } catch {
                finish(s);
                return respond(res,503,{error:'No supported voice link'});
            }
            s.timer = setTimeout(() => finish(s),15000);
            return respond(res,201,{session_id:s.id, websocket_url:origin.origin.replace(/^http/,'ws')+'/voice/'+s.ticket});
        }
        if (req.method === 'POST' && path === talk+'/close') {
            let body = '';
            for await (const chunk of req) {
                if (body.length+chunk.length > 1024) return respond(res,413);
                body += chunk;
            }
            let id;
            try { id=JSON.parse(body).session_id; } catch { return respond(res,400); }
            if (typeof id !== 'string' || !/^[a-f0-9]{40}$/.test(id)) return respond(res,400);
            if (session?.id === id) finish(session);
            return respond(res,204);
        }
        return respond(res,404);
    } catch {
        if (!res.headersSent) respond(res,500,{error:'Gateway error'});
        else res.destroy();
    }
});

server.on('upgrade',(req, socket, head) => {
    const s = session;
    if (!s?.ticket || req.url !== '/voice/'+s.ticket || (localUI && req.headers.host !== origin.host)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
    }
    s.ticket = null;
    sockets.handleUpgrade(req,socket,head,ws => {
        s.socket = ws;
        clearTimeout(s.timer);
        s.timer = setTimeout(() => finish(s),300000);
        ws.on('close',() => finish(s)).on('error',() => finish(s));
        let budget = 10, last = Date.now();
        ws.on('message',(bytes,binary) => {
            if (session !== s) return;
            const now = Date.now();
            budget = Math.min(10, budget + (now-last)/18);
            last = now;
            if (!binary || bytes.length !== 640 || budget < 1) return finish(s);
            budget -= 1;
            try { media.send(bytes); } catch { finish(s); }
        });
    });
});
media.setMaxListeners(80);
server.headersTimeout = 10000;
server.requestTimeout = 15000;
server.listen(port,host,() => {
    media.start();
    process.send?.({listening: true});
    console.log((demo ? 'Demo at ' : 'Gateway at ')+origin.origin);
});
function shutdown() {
    finish(session);
    media.stop();
    server.close();
    server.closeAllConnections();
}
process.once('SIGINT',shutdown);
process.once('SIGTERM',shutdown);
