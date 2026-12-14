// 20 ms frames of mono 16 kHz signed PCM, little endian.
class PcmCapture extends AudioWorkletProcessor {
    constructor() {
        super();
        this.frame = new DataView(new ArrayBuffer(640));
        this.offset = 0;
    }

    process(inputs) {
        for (const value of inputs[0]?.[0] ?? []) {
            const sample = Math.max(-1, Math.min(1, value));
            this.frame.setInt16(this.offset, sample * (sample < 0 ? 32768 : 32767), true);
            this.offset += 2;
            if (this.offset === this.frame.byteLength) {
                this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
                this.frame = new DataView(new ArrayBuffer(640));
                this.offset = 0;
            }
        }
        return true;
    }
}
registerProcessor('pcm-capture', PcmCapture);
