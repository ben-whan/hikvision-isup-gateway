// Call from a user gesture. openSession and closeSession call your authorized Laravel routes.
export async function startIntercom(openSession, closeSession, onError = console.error) {
    const audio = new AudioContext({ sampleRate: 16000 });
    let mic, session, socket, capture;
    let stopped = false;
    let nextPlay = 0;

    async function stop() {
        if (stopped) return;
        stopped = true;
        if (socket) {
            socket.onclose = null;
            socket.close();
        }
        capture?.disconnect();
        mic?.getTracks().forEach(track => track.stop());
        try {
            await audio.close();
        } finally {
            if (session) await closeSession(session.session_id);
        }
    }

    try {
        await audio.resume();
        await audio.audioWorklet.addModule(new URL('./pcm-capture.js', import.meta.url));
        mic = await navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true }
        });
        capture = new AudioWorkletNode(audio, 'pcm-capture', { numberOfOutputs: 0 });
        audio.createMediaStreamSource(mic).connect(capture);
        session = await openSession();
        socket = new WebSocket(session.websocket_url);
        socket.binaryType = 'arraybuffer';
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Intercom connection timed out.')), 10000);
            socket.onopen = () => { clearTimeout(timer); resolve(); };
            socket.onerror = socket.onclose = () => { clearTimeout(timer); reject(new Error('Intercom connection failed.')); };
        });
        socket.onclose = () => stop().catch(onError);
        capture.port.onmessage = ({ data }) => {
            if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 32000) socket.send(data);
        };
        socket.onmessage = ({ data }) => {
            if (!(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength % 2 || data.byteLength > 32000) return;
            if (nextPlay > audio.currentTime + 0.5) return;
            const view = new DataView(data);
            const buffer = audio.createBuffer(1, data.byteLength / 2, 16000);
            const samples = buffer.getChannelData(0);
            for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
            const player = audio.createBufferSource();
            player.buffer = buffer;
            player.connect(audio.destination);
            nextPlay = Math.max(nextPlay, audio.currentTime + 0.015);
            player.start(nextPlay);
            nextPlay += buffer.duration;
        };
        return stop;
    } catch (error) {
        await stop();
        throw error;
    }
}
