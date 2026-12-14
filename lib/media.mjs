import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createInterface } from 'node:readline';
import { encodeFrame, decodeFrame } from './audio.mjs';

// fd 3 carries MPEG-PS, fd 4 carries framed A-law packets, fd 5 carries state.
export class Media extends EventEmitter {
    constructor(demo) {
        super();
        this.demo = demo;
        this.frame = null;
        this.online = false;
        this.closed = false;
    }

    start() {
        const input = this.demo ? ['-re', '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=6'] :
            ['-probesize', '1M', '-analyzeduration', '1000000', '-f', 'mpeg', '-i', 'pipe:0'];
        const ff = spawn(process.env.FFMPEG || 'ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error',
            ...input, '-an', '-vf', 'fps=6,scale=min(960\\,iw):-2', '-threads', '1', '-c:v', 'mjpeg',
            '-q:v', '5', '-f', 'image2pipe', 'pipe:1'], {stdio:['pipe','pipe','ignore']});
        this.ff = ff;
        let pending = Buffer.alloc(0);
        ff.stdout.on('data', bytes => {
            if (this.ff !== ff) return;
            pending = Buffer.concat([pending, bytes]);
            if (pending.length > 4*1024*1024) return this.restart(ff);
            for (;;) {
                const end = pending.indexOf(Buffer.from([255,217]));
                if (end < 0) break;
                const image = pending.subarray(0, end+2);
                pending = pending.subarray(end+2);
                if (image[0] === 255 && image[1] === 216) {
                    this.frame = image;
                    this.frameAt = Date.now();
                    this.emit('frame', image);
                }
            }
        });
        const failed = () => this.restart(ff);
        ff.on('error', failed).on('exit', failed);
        ff.stdin.on('error', failed);
        if (this.demo) { this.online = true; return; }

        const bridge = spawn(process.env.ISUP_BRIDGE || './build/isup-bridge', [], {
            env: {...process.env, LD_LIBRARY_PATH: [process.env.ISUP_LIB_DIR,process.env.LD_LIBRARY_PATH].filter(Boolean).join(':')},
            stdio: ['pipe','ignore','inherit','pipe','pipe','pipe']
        });
        this.bridge = bridge;
        bridge.on('error', failed).on('exit', failed);
        bridge.stdin.on('error', failed);
        bridge.stdio[3].pipe(ff.stdin);
        let packets = Buffer.alloc(0);
        bridge.stdio[4].on('data', bytes => {
            packets = Buffer.concat([packets, bytes]);
            // A generation number prevents delayed audio from crossing session boundaries.
            while (packets.length >= 8) {
                const generation = packets.readUInt32BE(0), size = packets.readUInt32BE(4);
                if (size > 16000) return this.restart(ff);
                if (packets.length < 8 + size) break;
                if (this.ff === ff && this.generation === generation)
                    this.emit('audio', decodeFrame(packets.subarray(8,8+size)));
                packets = packets.subarray(8+size);
            }
        });
        createInterface({input:bridge.stdio[5]}).on('line', line => {
            if (this.ff !== ff) return;
            if (line === 'online' && !this.online) {
                this.online = true;
                this.frameAt = Date.now();
                bridge.stdin.write('video\n');
                this.watchdog = setInterval(() => {
                    if (Date.now()-this.frameAt > 15000) this.restart(ff);
                },3000);
            }
            if (line.startsWith('ready ')) this.emit('ready', Number(line.slice(6)));
            if (line.startsWith('failed ')) this.emit('talkError', Number(line.slice(7)));
        });
    }

    restart(ff) {
        if (this.ff !== ff) return;
        this.ff = null;
        clearInterval(this.watchdog);
        this.online = false;
        this.frame = null;
        this.emit('offline');
        if (this.bridge) {
            const old = this.bridge;
            old.stdin.end();
            const force = setTimeout(() => old.kill('SIGKILL'),1500);
            force.unref();
            old.once('close',() => clearTimeout(force));
        }
        this.bridge = null;
        ff.kill();
        if (!this.closed) {
            console.error('Media source disconnected. Retrying in 3 seconds.');
            this.timer = setTimeout(() => this.start(), 3000);
        }
    }

    currentFrame() {
        return Date.now() - this.frameAt <= 3000 ? this.frame : null;
    }

    async open() {
        if (!this.online) throw new Error('Device offline');
        const generation = this.nextGeneration = ((this.nextGeneration || 0) % 0xfffffffe) + 1;
        this.generation = generation;
        if (this.demo) return;
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 7000);
        const failure = g => { if (g === generation) abort.abort(); };
        const offline = () => abort.abort();
        this.on('talkError', failure).once('offline', offline);
        try {
            const ready = once(this, 'ready', {signal:abort.signal});
            this.bridge.stdin.write('open '+generation+'\n');
            if ((await ready)[0] !== generation) throw new Error('Unexpected talk link');
        } finally {
            clearTimeout(timer);
            this.off('talkError',failure).off('offline',offline);
        }
    }

    send(pcm) {
        if (!this.generation) throw new Error('Session ended');
        const audio = encodeFrame(pcm);
        if (this.demo) { this.emit('audio', decodeFrame(audio)); return; }
        if (!this.bridge || this.bridge.stdin.writableLength > 16384) throw new Error('Media link busy');
        this.bridge.stdin.write('audio '+this.generation+' '+audio.toString('hex')+'\n');
    }

    end() {
        if (this.generation && this.bridge?.stdin.writable)
            this.bridge.stdin.write('close '+this.generation+'\n');
        this.generation = 0;
    }

    stop() {
        this.closed = true;
        clearTimeout(this.timer);
        if (this.ff) this.restart(this.ff);
    }
}
