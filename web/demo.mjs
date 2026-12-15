import {startIntercom} from './intercom.mjs';
const el = id => document.getElementById(id);
const config = await (await fetch('/ui/config')).json();
el('source').textContent = config.laravel ? 'Laravel 插件联调 · FFmpeg 测试图和 G.711 对讲回声。请使用耳机。' :
    config.demo ? '模拟设备：FFmpeg 测试图、G.711 音频回声。请使用耳机。' :
    '真机模式：预览和截图来自已注册设备，对讲会向设备扬声器发送麦克风声音。';
async function api(path, method='GET', body) {
    const result = await fetch(config.base+path,{method, headers:{'X-Local-Demo':'1','Content-Type':'application/json'},body});
    if (!result.ok) throw new Error('请求失败 HTTP '+result.status);
    return result;
}
function action(id,run) {
    el(id).onclick = async () => {
        try { await run(); } catch (e) {el('status').value = e.message;}
    };
}
action('preview',async () => {
    el('live').src = (await (await api(config.stream+'/playback')).json()).playback_url;
    el('live').hidden = false;
    el('status').value = '实时预览，可再次点击续期';
});
action('snapshot',async () => {
    const image = await (await api(config.stream+'/frame')).blob();
    if (el('still').src) URL.revokeObjectURL(el('still').src);
    el('still').src = URL.createObjectURL(image);
    el('still').hidden = false;
    el('status').value = '已抓取一帧 JPEG';
});
let stop;
function idle() {el('open').disabled=false; el('close').disabled=true;}
action('open',async () => {
    el('open').disabled=true;
    try {
        stop = await startIntercom(async () => (await api(config.channel+'/talk','POST')).json(),
            async id => {try {await api(config.channel+'/talk/close','POST',JSON.stringify({session_id:id}));} finally {idle();}});
        el('close').disabled=false;
        el('status').value='对讲已连接';
    } catch (e) {idle(); throw e;}
});
action('close',async () => {await stop(); el('status').value='对讲已结束';});
