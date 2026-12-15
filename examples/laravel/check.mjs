import assert from 'node:assert/strict';
import {once} from 'node:events';
import WebSocket from 'ws';
import {decodeFrame,encodeFrame} from '../../lib/audio.mjs';

export async function check(origin,gateway) {
    const headers = {'Content-Type':'application/json', 'X-Local-Demo':'1', Origin:origin};
    const post = (path, body) => fetch(origin+path,{method:'POST',headers,body:JSON.stringify(body)});
    assert.equal((await (await fetch(origin+'/ui/config')).json()).laravel,true);
    assert.match(await (await fetch(origin)).text(),/开始对讲/);
    for (const asset of ['demo.mjs','intercom.mjs','pcm-capture.js'])
        assert.match((await fetch(origin+'/'+asset)).headers.get('content-type'),/javascript/);
    assert.equal((await fetch(gateway+'/cameras/front/101/frame')).status,401);
    const preview = await (await fetch(origin+'/camera/101/playback')).json();
    const stream = await fetch(preview.playback_url);
    assert.match(stream.headers.get('content-type'),/multipart\/x-mixed-replace/);
    const reader = stream.body.getReader();
    assert.ok((await reader.read()).value.length > 0);
    await reader.cancel();
    const frame = Buffer.from(await (await fetch(origin+'/camera/101/frame')).arrayBuffer());
    assert.equal(frame.readUInt16BE(0),0xffd8);
    assert.equal(frame.readUInt16BE(frame.length-2),0xffd9);
    assert.equal((await fetch(origin+'/camera/1/talk',{method:'POST'})).status,403);
    const opened = await post('/camera/1/talk');
    assert.equal(opened.status,201);
    const {websocket_url,session_id} = await opened.json();
    const ws = new WebSocket(websocket_url);
    try {
        await once(ws,'open',{signal:AbortSignal.timeout(3000)});
        const echo = once(ws,'message',{signal:AbortSignal.timeout(3000)});
        const pcm = Buffer.alloc(640,0x21);
        ws.send(pcm);
        assert.deepEqual((await echo)[0],decodeFrame(encodeFrame(pcm)));
        const closed = once(ws,'close',{signal:AbortSignal.timeout(3000)});
        assert.equal((await post('/camera/1/talk/close',{session_id})).status,204);
        await closed;
    } finally {
        ws.terminate();
    }
    console.log('PASS Laravel → plugin → gateway: MJPEG, JPEG, talk audio and session close');
}
