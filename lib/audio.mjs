// ITU-T G.711 A-law, 8 kHz mono. One browser frame is 320 signed samples.
export function encodeFrame(pcm) {
    if (pcm.length !== 640) throw new Error('Expected 20 ms of PCM');
    const result = Buffer.alloc(160);
    for (let i = 0; i < result.length; i++) {
        let sample = (pcm.readInt16LE(4*i) + pcm.readInt16LE(4*i+2)) >> 1;
        const mask = sample >= 0 ? 0xd5 : 0x55;
        if (sample < 0) sample = -sample - 1;
        const segment = Math.max(0, 24 - Math.clz32(sample));
        const mantissa = (sample >> Math.max(4, segment + 3)) & 15;
        result[i] = ((segment << 4) | mantissa) ^ mask;
    }
    return result;
}

export function decodeFrame(data) {
    const pcm = Buffer.alloc(data.length * 4);
    for (let i = 0; i < data.length; i++) {
        const value = data[i] ^ 0x55;
        const segment = (value >> 4) & 7;
        let sample = (value & 15) * 16 + 8;
        if (segment) sample = (sample + 256) << (segment - 1);
        if (!(value & 128)) sample = -sample;
        pcm.writeInt16LE(sample, i*4);
        pcm.writeInt16LE(sample, i*4 + 2);
    }
    return pcm;
}
