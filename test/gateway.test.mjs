import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import WebSocket from 'ws';
import {encodeFrame,decodeFrame} from '../lib/audio.mjs';

test('A-law wire vectors and 20 ms framing',() => {
    const pcm = Buffer.alloc(640);
    pcm.writeInt16LE(-32768,0);
    pcm.writeInt16LE(-32768,2);
    pcm.writeInt16LE(32767,4);
    pcm.writeInt16LE(32767,6);
    const data = encodeFrame(pcm);
    assert.equal(data.length,160);
    assert.deepEqual([...data.subarray(0,3)],[0x2a,0xaa,0xd5]);
    assert.equal(decodeFrame(data).readInt16LE(0),-32256);
    assert.equal(decodeFrame(data).length,640);
});

test('README demo over HTTP and WebSocket', {timeout:30000}, async t => {
    const probe = createServer();
    probe.listen(0,'127.0.0.1');
    await once(probe,'listening');
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const origin = 'http://127.0.0.1:'+port;
    const key = randomBytes(24).toString('hex');
    const child = spawn(process.execPath,['server.mjs','--demo'],{
        env:{...process.env,PORT:String(port),GATEWAY_TOKEN:key},stdio:['ignore','pipe','pipe']
    });
    t.after(async () => {
        if (child.exitCode === null && !child.signalCode) {
            const exit = once(child,'exit');
            child.kill();
            await exit;
        }
    });
    const base = origin+'/cameras/front/';
    const api = (path, options={}) => fetch(base+path,{
        headers:{Authorization:'Bearer '+key},...options
    });
    let jpeg;
    for (let i=0;i<80;i++) {
        const res = await api('101/frame').catch(() => null);
        if (res?.ok) {jpeg=Buffer.from(await res.arrayBuffer());break;}
        await delay(100);
    }
    assert.ok(jpeg?.length>1000,'FFmpeg generated a real JPEG');
    assert.equal(jpeg.readUInt16BE(),0xffd8);
    assert.equal(jpeg.readUInt16BE(jpeg.length-2),0xffd9);
    const decoded = spawnSync(process.env.FFMPEG || 'ffmpeg',
        ['-v','error','-f','mjpeg','-i','pipe:0','-frames:v','1','-f','null','-'], {input:jpeg});
    assert.equal(decoded.status,0,'FFmpeg decodes the snapshot');
    assert.equal((await fetch(base+'101/frame')).status,401);
    assert.equal((await api('201/frame')).status,404);
    assert.equal((await (await fetch(origin)).text()).includes('开始对讲'),true);
    assert.equal((await fetch(base+'101/frame',{headers:{'X-Local-Demo':'1',Origin:'https://other.example'}})).status,401);

    const {playback_url} = await (await api('101/playback')).json();
    const altered = new URL(playback_url);
    altered.searchParams.set('expires',String(Date.now()+600000));
    assert.equal((await fetch(altered)).status,403);
    const preview = await fetch(playback_url);
    assert.match(preview.headers.get('content-type'),/multipart/);
    const reader = preview.body.getReader();
    const {value} = await reader.read();
    assert.match(Buffer.from(value).toString('latin1'),/Content-Type: image\/jpeg/);
    await reader.cancel();

    const start = () => api('1/talk',{method:'POST'});
    const close = id => api('1/talk/close',{method:'POST',body:JSON.stringify({session_id:id})});
    const created = await start();
    assert.equal(created.status,201);
    const session = await created.json();
    assert.equal((await start()).status,409);
    const socket = new WebSocket(session.websocket_url);
    await once(socket,'open');
    const duplicate = new WebSocket(session.websocket_url);
    const [error] = await once(duplicate,'error');
    assert.match(error.message,/403/);
    const input = Buffer.alloc(640);
    for (let i=0;i<320;i++) input.writeInt16LE(Math.round(12000*Math.sin(i/6)),2*i);
    const echo = once(socket,'message');
    socket.send(input);
    const [output] = await echo;
    assert.deepEqual(output,decodeFrame(encodeFrame(input)));
    const ended = once(socket,'close');
    assert.equal((await close(session.session_id)).status,204);
    await ended;
    const next = await (await start()).json();
    assert.notEqual(next.session_id,session.session_id);
    assert.equal((await close(session.session_id)).status,204);
    assert.equal((await start()).status,409);
    assert.equal((await close(next.session_id)).status,204);
});
